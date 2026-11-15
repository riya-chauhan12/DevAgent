// Minimal GitHub REST client (plain fetch, no extra dependency).
const API = "https://api.github.com";

export class GhError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

async function call<T>(
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ data: T; headers: Headers }> {
  const res = await fetch(API + path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "DevAgent-cli",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = Array.isArray(json.errors)
      ? json.errors.map((e: any) => e.message ?? e.code).join("; ")
      : "";
    throw new GhError([json.message ?? res.statusText, detail].filter(Boolean).join(" - "), res.status);
  }
  return { data: json as T, headers: res.headers };
}

export interface GhUser {
  login: string;
  name: string | null;
  id: number;
  scopes: string | null; // classic tokens only; null for fine-grained tokens
}

export async function getUser(token: string): Promise<GhUser> {
  const { data, headers } = await call<{ login: string; name: string | null; id: number }>(
    token,
    "GET",
    "/user",
  );
  return { login: data.login, name: data.name, id: data.id, scopes: headers.get("x-oauth-scopes") };
}

export async function createRepo(
  token: string,
  name: string,
  opts: { private: boolean; description?: string },
) {
  const { data } = await call<{ clone_url: string; html_url: string; full_name: string }>(
    token,
    "POST",
    "/user/repos",
    { name, private: opts.private, description: opts.description },
  );
  return data;
}

export async function getDefaultBranch(token: string, owner: string, repo: string) {
  const { data } = await call<{ default_branch: string }>(token, "GET", `/repos/${owner}/${repo}`);
  return data.default_branch;
}

export async function createPullRequest(
  token: string,
  owner: string,
  repo: string,
  pr: { title: string; head: string; base: string; body: string },
) {
  const { data } = await call<{ html_url: string; number: number }>(
    token,
    "POST",
    `/repos/${owner}/${repo}/pulls`,
    pr,
  );
  return data;
}

/** https://github.com/o/r.git  |  git@github.com:o/r.git  ->  {owner, repo} */
export function parseRemote(url: string): { owner: string; repo: string } | undefined {
  const m = url.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i);
  return m ? { owner: m[1]!, repo: m[2]! } : undefined;
}
