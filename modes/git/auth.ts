// Connects DevAgent to your GitHub account.
// Token sources, in priority order:
//   1. GITHUB_TOKEN env var
//   2. ~/.devagent/github.json (saved by the "paste a token" option, chmod 600)
//   3. GitHub CLI (`gh auth token`) if you logged in with `gh auth login`
// The token is NEVER written into the repo or into the remote URL. For pushes it is passed to git
// through environment variables (not visible in `ps`) for that single command only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { confirm, isCancel, log, note, password, select } from "@clack/prompts";
import chalk from "chalk";
import { getUser, type GhUser } from "./github";

const DIR = path.join(os.homedir(), ".devagent");
const FILE = path.join(DIR, "github.json");

function readSaved(): string | undefined {
  try {
    return JSON.parse(fs.readFileSync(FILE, "utf8")).token || undefined;
  } catch {
    return undefined;
  }
}
function saveToken(token: string, login: string) {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(FILE, JSON.stringify({ token, login }), { mode: 0o600 });
}
function clearSaved() {
  fs.rmSync(FILE, { force: true });
}

const ghInstalled = () => spawnSync("gh", ["--version"]).status === 0;
function ghCliToken(): string | undefined {
  const r = spawnSync("gh", ["auth", "token"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() || undefined : undefined;
}

export function getToken(): string | undefined {
  return process.env.GITHUB_TOKEN?.trim() || readSaved() || ghCliToken();
}

export interface Session extends GhUser {
  token: string;
}
let cached: Session | undefined;

/** Validates the token against GitHub once per run. Returns undefined if not connected / offline. */
export async function getSession(): Promise<Session | undefined> {
  if (cached) return cached;
  const token = getToken();
  if (!token) return undefined;
  try {
    cached = { ...(await getUser(token)), token };
    return cached;
  } catch {
    return undefined;
  }
}

/** Returns a session, running the connect flow if needed. */
export async function ensureConnected(): Promise<Session | undefined> {
  return (await getSession()) ?? (await connectFlow());
}

export async function connectFlow(): Promise<Session | undefined> {
  const current = await getSession();
  if (current) {
    const choice = await select({
      message: `Connected as @${current.login}`,
      options: [
        { value: "keep", label: "Keep this account" },
        { value: "switch", label: "Switch account / replace token" },
        { value: "logout", label: "Disconnect (forget saved token)" },
      ],
    });
    if (isCancel(choice) || choice === "keep") return current;
    if (choice === "logout") {
      clearSaved();
      cached = undefined;
      log.success("Saved token removed. (GITHUB_TOKEN env / gh CLI logins are not touched.)");
      return undefined;
    }
    cached = undefined;
  }

  const options = [
    ...(ghInstalled()
      ? [{ value: "gh", label: "Log in with GitHub CLI", hint: "opens browser, easiest" }]
      : []),
    { value: "pat", label: "Paste a Personal Access Token", hint: "works everywhere" },
    { value: "cancel", label: "Cancel" },
  ];
  const how = await select({ message: "How do you want to connect GitHub?", options });
  if (isCancel(how) || how === "cancel") return undefined;

  if (how === "gh") {
    spawnSync("gh", ["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web"], {
      stdio: "inherit",
    });
    const s = await getSession();
    if (s) log.success(`Connected as @${s.login}`);
    else log.error("GitHub CLI login did not finish.");
    return s;
  }

  note(
    [
      "1. Open: https://github.com/settings/tokens/new?scopes=repo&description=DevAgent",
      "2. Click \"Generate token\" and copy it (starts with ghp_ or github_pat_).",
      "   Needs the `repo` permission (fine-grained: Contents + Pull requests: read/write).",
    ].join("\n"),
    "Create a token",
  );
  const token = await password({
    message: "Paste your token (input is hidden)",
    validate: (v) => (v?.trim() ? undefined : "Token required"),
  });
  if (isCancel(token)) return undefined;
  try {
    const user = await getUser(token.trim());
    if (user.scopes !== null && !/\brepo\b/.test(user.scopes)) {
      log.warn("Token is valid but has no `repo` scope - push / PR / create-repo will fail.");
    }
    const keep = await confirm({
      message: `Save token for @${user.login} in ${FILE} (permissions 600)?`,
      initialValue: true,
    });
    if (keep === true) saveToken(token.trim(), user.login);
    cached = { ...user, token: token.trim() };
    log.success(`Connected as @${user.login}`);
    return cached;
  } catch (e) {
    log.error(`GitHub rejected that token: ${(e as Error).message}`);
    return undefined;
  }
}

/** Env vars that make ONE git command authenticate to github.com over https. */
export function authEnvFor(remoteUrl: string): Record<string, string> | undefined {
  if (!/^https:\/\/github\.com\//i.test(remoteUrl)) return undefined; // ssh remotes use your SSH key
  const token = getToken();
  if (!token) return undefined;
  const b64 = Buffer.from(`x-access-token:${token}`).toString("base64");
  const n = Number(process.env.GIT_CONFIG_COUNT ?? 0) || 0;
  return {
    GIT_CONFIG_COUNT: String(n + 1),
    [`GIT_CONFIG_KEY_${n}`]: "http.https://github.com/.extraheader",
    [`GIT_CONFIG_VALUE_${n}`]: `AUTHORIZATION: basic ${b64}`,
  };
}

export const needsAuth = (url: string) => /^https:\/\/github\.com\//i.test(url) && !getToken();
export const dim = chalk.dim;
