// Thin wrapper around the git CLI.
// - Arguments are passed as an ARRAY (no shell), so file names / messages can never inject commands.
// - Every call runs from the repo root, so paths from `git status` always match.
import { spawn, spawnSync } from "node:child_process";

export interface GitResult {
  ok: boolean;
  out: string;
  err: string;
  code: number;
}
export interface GitOpts {
  input?: string;
  env?: Record<string, string>;
}

let root = process.cwd();

const baseEnv = (extra?: Record<string, string>): NodeJS.ProcessEnv => ({
  ...process.env,
  GIT_TERMINAL_PROMPT: "0", // never hang waiting for a username/password prompt
  LC_ALL: "C", // stable English messages
  ...extra,
});

/** Call once when Git mode starts: pins every later command to the repo root. */
export function refreshRoot(): void {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  root = r.status === 0 && r.stdout.trim() ? r.stdout.trim() : process.cwd();
}
export const getRoot = () => root;

/** Synchronous: for fast, local commands (status, log, add, commit). */
export function git(args: string[], opts: GitOpts = {}): GitResult {
  const r = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    input: opts.input,
    maxBuffer: 32 * 1024 * 1024,
    env: baseEnv(opts.env),
  });
  if (r.error) return { ok: false, out: "", err: r.error.message, code: -1 };
  return {
    ok: r.status === 0,
    out: (r.stdout ?? "").trimEnd(),
    err: (r.stderr ?? "").trim(),
    code: r.status ?? -1,
  };
}

/** Async: for network commands (push/pull/fetch) so the spinner keeps animating. */
export function gitAsync(args: string[], opts: GitOpts = {}): Promise<GitResult> {
  return new Promise((resolve) => {
    const p = spawn("git", args, { cwd: root, env: baseEnv(opts.env) });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => resolve({ ok: false, out, err: e.message, code: -1 }));
    p.on("close", (code) =>
      resolve({ ok: code === 0, out: out.trimEnd(), err: err.trim(), code: code ?? -1 }),
    );
  });
}

export const gitAvailable = () => spawnSync("git", ["--version"]).status === 0;
export const isRepo = () => git(["rev-parse", "--is-inside-work-tree"]).out === "true";
export const hasCommits = () => git(["rev-parse", "--verify", "-q", "HEAD"]).ok;
export const remoteName = () => git(["remote"]).out.split("\n")[0]?.trim() || undefined;
export const remoteUrl = (name: string) => git(["remote", "get-url", name]).out;
export const clip = (s: string, n = 600) => (s.length > n ? s.slice(0, n) + "…" : s);
