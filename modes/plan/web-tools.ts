import {tool } from 'ai'
import {z} from 'zod'
import Firecrawl from '@mendable/firecrawl-js'
import type { ActionTracker } from '../agent/actionTracker'

//initializing the firecrawl
let client:Firecrawl |null=null;
function getClient(): Firecrawl{
    if(client) return client;
     const apiKey = process.env.FIRECRAWL_API_KEY?.trim();
     if (!apiKey) throw new Error("FIRECRAWL_API_KEY is not set");
     client = new Firecrawl({ apiKey });
    return client;

}

//slice the result
function clip(s:string,n=8000):string{
    return s.length>n?s.slice(0,n)+'\n_[truncated]':s;
}

function isPrivateHost(u: string): boolean {
  const h = new URL(u).hostname;
  return (
    h === "localhost" ||
    h === "[::1]" ||
    /^(127\.|10\.|0\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)
  );
}

// only public http(s) URLs: blocks file://, localhost, LAN addresses
const publicUrl = z
  .string()
  .url()
  .refine((u) => /^https?:\/\//i.test(u) && !isPrivateHost(u), "Only public http(s) URLs are allowed");

const errText = (e: unknown) => `Error: ${e instanceof Error ? e.message : String(e)}`;

export function createWebTools(tracker: ActionTracker) {
  return {
    web_search: tool({
      description: "Search the web. Returns a numbered list of title, URL and description.",
      inputSchema: z.object({
        query: z.string().min(1),
        limit: z.number().int().min(1).max(10).optional().default(5),
      }),
      execute: async ({ query, limit }) => {
        try {
          const res = await getClient().search(query, { limit, sources: ["web"] });
          const items = (res.web ?? []).slice(0, limit);
          const out =
            items
              .map((d, i) => {
                const title = ("title" in d && d.title) || "(untitled)";
                const url = ("url" in d && d.url) || "";
                const desc = ("description" in d && d.description) || "";
                return `${i + 1}. ${title}\n   ${url}\n   ${desc}`;
              })
              .join("\n\n") || "(no results)";
          tracker.log({
            type: "code_analysis",
            path: `web_search:${query}`,
            details: { after: out, toolName: "web_search" },
            status: "executed",
          });
          return clip(out);
        } catch (e) {
          return errText(e);
        }
      },
    }),

    web_crawl: tool({
      description: "Scrape a public web page into markdown text. Best choice for documentation pages.",
      inputSchema: z.object({ url: publicUrl }),
      execute: async ({ url }) => {
        try {
          const doc = await getClient().scrape(url, { formats: ["markdown"] });
          const md = (doc as { markdown?: string }).markdown ?? "";
          tracker.log({
            type: "code_analysis",
            path: `web_crawl:${url}`,
            details: { after: clip(md), toolName: "web_crawl" },
            status: "executed",
          });
          return clip(md) || "(empty)";
        } catch (e) {
          return errText(e);
        }
      },
    }),

    fetch_url: tool({
      description: "Raw HTTP GET of a public URL (use for JSON/APIs). For documentation pages prefer web_crawl.",
      inputSchema: z.object({ url: publicUrl }),
      execute: async ({ url }) => {
        try {
          const r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(15_000) });
          const body = await r.text();
          const out = `HTTP ${r.status}\n\n${clip(body, 16_000)}`;
          tracker.log({
            type: "code_analysis",
            path: `fetch:${url}`,
            details: { after: out, toolName: "fetch_url" },
            status: "executed",
          });
          return out;
        } catch (e) {
          return errText(e);
        }
      },
    }),
  };
}

