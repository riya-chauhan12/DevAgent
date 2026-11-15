import fs from "node:fs";
import path from "node:path";
import chalk from "chalk";
import { confirm, isCancel, log, multiselect, note, select, spinner, text } from "@clack/prompts";
import {
  clip, git, gitAsync, gitAvailable, getRoot, hasCommits, isRepo, refreshRoot, remoteName, remoteUrl,
} from "./exec";
import { readStatus, renderStatus, type RepoStatus } from "./status";
import { codeLabel, colorDiff, isSensitive } from "./ui";
import { authEnvFor, connectFlow, ensureConnected, getSession, needsAuth } from "./auth";
import { createPullRequest, createRepo, getDefaultBranch, parseRemote } from "./github";
import { suggestCommitMessage } from "./ai";

type Opt = { value: string; label: string; hint?: string };

// ───────────────────────────── entry point ─────────────────────────────
export async function runGitMode(): Promise<void> {
  console.log(chalk.bold("\n🌿 Git Mode\n"));
  if (!gitAvailable()) {
    log.error("git is not installed or not on PATH.");
    return;
  }
  refreshRoot();
  if (!isRepo()) {
    if (!(await initFlow())) return;
    refreshRoot();
  }
  const session = await getSession(); // one cached API call, tells us who you are

  while (true) {
    const st = readStatus();
    const { title, body } = renderStatus(st);
    note(body, session ? `${title} · @${session.login}` : `${title} · GitHub not connected`);

    const action = await select({ message: "What next?", options: menuFor(st, session?.login) });
    if (isCancel(action) || action === "back") return;

    try {
      if (action === "commit") await commitFlow();
      else if (action === "stage") await stageFlow(st);
      else if (action === "unstage") await unstageFlow(st);
      else if (action === "push") await pushFlow();
      else if (action === "pull") await pullFlow();
      else if (action === "diff") await diffFlow(st);
      else if (action === "branch") await branchFlow(st);
      else if (action === "log") historyFlow();
      else if (action === "pr") await prFlow(st);
      else if (action === "publish") await publishFlow();
      else if (action === "connect") await connectFlow();
    } catch (e) {
      log.error((e as Error).message); // never crash the menu
    }
  }
}

/** Used by Agent / Plan mode right after they write files. */
export async function offerCommitAfterChanges(): Promise<void> {
  refreshRoot();
  if (!gitAvailable() || !isRepo()) return;
  const st = readStatus();
  const n = st.staged.length + st.unstaged.length + st.untracked.length;
  if (!n) return;
  const yes = await confirm({ message: `Commit these changes now? (${n} file(s) changed)`, initialValue: false });
  if (yes === true) await commitFlow();
}

// ───────────────────────────── menu ─────────────────────────────
function menuFor(st: RepoStatus, login?: string): Opt[] {
  const dirty = st.unstaged.length + st.untracked.length;
  const o: Opt[] = [];
  if (st.staged.length + dirty > 0)
    o.push({ value: "commit", label: "Commit", hint: `${st.staged.length} staged · ${dirty} unstaged` });
  if (dirty) o.push({ value: "stage", label: "Stage files" });
  if (st.staged.length) o.push({ value: "unstage", label: "Unstage files" });
  if (st.staged.length + st.unstaged.length) o.push({ value: "diff", label: "View diff" });
  const hasRemote = !!remoteName();
  if (!hasRemote) o.push({ value: "publish", label: "Publish to GitHub", hint: "create repo + push" });
  else {
    o.push({
      value: "push",
      label: "Push",
      hint: !st.upstream ? "first push" : st.ahead ? `↑${st.ahead} to send` : "up to date",
    });
    o.push({ value: "pull", label: "Pull", hint: st.behind ? `↓${st.behind} to get` : "fast-forward only" });
    o.push({ value: "pr", label: "Open pull request" });
  }
  o.push({ value: "branch", label: "Branches", hint: st.branch });
  o.push({ value: "log", label: "History", hint: "last 15 commits" });
  o.push({ value: "connect", label: "GitHub account", hint: login ? `@${login}` : "not connected" });
  o.push({ value: "back", label: "← Back to main menu" });
  return o;
}

// ───────────────────────────── staging ─────────────────────────────
async function stageFlow(st: RepoStatus): Promise<number> {
  const items = [
    ...st.unstaged.map((e) => ({ path: e.path, code: e.code })),
    ...st.untracked.map((p) => ({ path: p, code: "?" })),
  ];
  if (!items.length) {
    log.info("Nothing to stage.");
    return 0;
  }
  const picked = await multiselect<string>({
    message: "Stage which files?  (space = toggle, enter = confirm)",
    options: items.map((i) => ({
      value: i.path,
      label: `${codeLabel(i.code)} ${i.path}`,
      hint: isSensitive(i.path) ? "⚠ looks like a secret" : undefined,
    })),
    initialValues: items.filter((i) => !isSensitive(i.path)).map((i) => i.path), // secrets start unchecked
    required: false,
  });
  if (isCancel(picked) || !picked.length) return 0;
  // pathspec from stdin: no arg-length limit; literal-pathspecs: "*" in a filename is just a filename
  const r = git(["add", "--pathspec-from-file=-", "--pathspec-file-nul"], {
    input: picked.join("\0"),
    env: { GIT_LITERAL_PATHSPECS: "1" },
  });
  if (!r.ok) log.error(clip(r.err));
  else log.success(`Staged ${picked.length} file(s)`);
  return r.ok ? picked.length : 0;
}

async function unstageFlow(st: RepoStatus): Promise<void> {
  const picked = await multiselect<string>({
    message: "Unstage which files?",
    options: st.staged.map((e) => ({ value: e.path, label: `${codeLabel(e.code)} ${e.path}` })),
    required: false,
  });
  if (isCancel(picked) || !picked.length) return;
  const args = hasCommits()
    ? ["restore", "--staged", "--pathspec-from-file=-", "--pathspec-file-nul"]
    : ["rm", "--cached", "-r", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"]; // no HEAD yet
  const r = git(args, { input: picked.join("\0"), env: { GIT_LITERAL_PATHSPECS: "1" } });
  r.ok ? log.success(`Unstaged ${picked.length} file(s)`) : log.error(clip(r.err));
}

// ───────────────────────────── commit ─────────────────────────────
async function ensureIdentity(): Promise<boolean> {
  if (git(["config", "user.name"]).out && git(["config", "user.email"]).out) return true;
  const s = await getSession();
  if (s) {
    const name = s.name || s.login;
    const email = `${s.id}+${s.login}@users.noreply.github.com`; // GitHub's private commit email
    const ok = await confirm({
      message: `Git has no author identity. Use your GitHub profile for this repo?\n  ${name} <${email}>`,
      initialValue: true,
    });
    if (ok === true) {
      git(["config", "user.name", name]);
      git(["config", "user.email", email]);
      return true;
    }
  }
  const name = await text({ message: "Your name for commits", validate: (v) => (v?.trim() ? undefined : "Required") });
  if (isCancel(name)) return false;
  const email = await text({ message: "Your email for commits", validate: (v) => (v?.includes("@") ? undefined : "Enter an email") });
  if (isCancel(email)) return false;
  git(["config", "user.name", name.trim()]);
  git(["config", "user.email", email.trim()]);
  return true;
}

export async function commitFlow(): Promise<void> {
  let st = readStatus();
  if (st.conflicted.length) return log.error("Resolve merge conflicts first, then commit.");
  if (!st.staged.length) {
    if (!(await stageFlow(st))) return;
    st = readStatus();
    if (!st.staged.length) return;
  }
  if (!(await ensureIdentity())) return;

  const secrets = st.staged.filter((e) => isSensitive(e.path));
  if (secrets.length) {
    log.warn(`Staged files that look like secrets: ${secrets.map((e) => e.path).join(", ")}`);
    const go = await confirm({ message: "Commit them anyway?", initialValue: false });
    if (go !== true) return;
  }

  log.info(`${st.staged.length} file(s) staged · ${git(["diff", "--cached", "--shortstat"]).out.trim()}`);
  const how = await select({
    message: "Commit message",
    options: [
      { value: "ai", label: "✨ Generate with AI", hint: "one small request (~1k tokens)" },
      { value: "manual", label: "Write it myself", hint: "0 tokens" },
    ],
  });
  if (isCancel(how)) return;

  let suggestion: string | undefined;
  if (how === "ai") {
    const sp = spinner();
    sp.start("Reading staged changes…");
    suggestion = await suggestCommitMessage();
    sp.stop(suggestion ? "Draft ready (edit it if you like)" : "AI unavailable - write it manually");
  }
  const msg = await text({
    message: "Message",
    initialValue: suggestion ?? "",
    validate: (v) => (v?.trim() ? undefined : "Message required"),
  });
  if (isCancel(msg)) return;

  const r = git(["commit", "-m", msg.trim()]);
  if (!r.ok) return log.error(clip(r.err || r.out, 1200)); // e.g. a pre-commit hook failed
  const hash = git(["rev-parse", "--short", "HEAD"]).out;
  log.success(`Committed ${chalk.yellow(hash)} ${msg.trim()}`);

  if (remoteName()) {
    const push = await confirm({ message: "Push now?", initialValue: true });
    if (push === true) await pushFlow();
  }
}

// ───────────────────────────── push / pull ─────────────────────────────
async function pushFlow(): Promise<void> {
  const st = readStatus();
  if (st.branch.startsWith("(")) return log.error("Detached HEAD - create/switch to a branch first.");
  if (!hasCommits()) return log.error("No commits yet - commit something first.");
  const remote = remoteName();
  if (!remote) return publishFlow();

  const url = remoteUrl(remote);
  if (needsAuth(url) && !(await ensureConnected())) return;

  const sp = spinner();
  sp.start(`Pushing ${st.branch} → ${remote}…`);
  const r = await gitAsync(st.upstream ? ["push"] : ["push", "-u", remote, st.branch], {
    env: authEnvFor(url),
  });
  if (r.ok) return sp.stop(chalk.green(`Pushed ${st.branch} → ${remote}`));
  sp.stop(chalk.red("Push failed"));
  log.error(clip(r.err, 800));
  if (/non-fast-forward|fetch first|rejected/i.test(r.err)) log.info("The remote has newer commits - run Pull first.");
  if (/authentication|could not read|403|401/i.test(r.err)) log.info("Auth problem - use “GitHub account” in the menu to reconnect.");
}

async function pullFlow(): Promise<void> {
  const st = readStatus();
  if (!st.upstream) return log.info("This branch has no upstream yet - push it first.");
  const remote = remoteName()!;
  const env = authEnvFor(remoteUrl(remote));
  if (needsAuth(remoteUrl(remote)) && !(await ensureConnected())) return;

  const sp = spinner();
  sp.start("Pulling…");
  let r = await gitAsync(["pull", "--ff-only"], { env });
  if (r.ok) return sp.stop(chalk.green(r.out.includes("Already up to date") ? "Already up to date" : "Pulled"));
  sp.stop(chalk.yellow("Could not fast-forward"));
  if (!/fast-forward|diverge/i.test(r.err)) return log.error(clip(r.err, 800));

  const rebase = await confirm({ message: "Your branch and the remote have diverged. Rebase your commits on top?", initialValue: false });
  if (rebase !== true) return;
  r = await gitAsync(["pull", "--rebase"], { env });
  if (r.ok) return log.success("Rebased and up to date");
  git(["rebase", "--abort"]); // leave the repo exactly as it was
  log.error("Rebase hit conflicts, so it was aborted and nothing changed. Resolve with plain `git pull` in a shell.");
}

// ───────────────────────────── diff / history ─────────────────────────────
async function diffFlow(st: RepoStatus): Promise<void> {
  const files = [...new Set([...st.staged, ...st.unstaged].map((e) => e.path))];
  const pick = await select({
    message: "Diff for which file?",
    options: files.slice(0, 30).map((f) => ({ value: f, label: f })),
  });
  if (isCancel(pick)) return;
  const args = hasCommits() ? ["diff", "HEAD", "-U2", "--no-color", "--", pick] : ["diff", "--cached", "-U2", "--no-color", "--", pick];
  const r = git(args, { env: { GIT_LITERAL_PATHSPECS: "1" } });
  console.log("\n" + (r.out ? colorDiff(r.out) : chalk.dim("(no textual diff)")) + "\n");
}

function historyFlow(): void {
  if (!hasCommits()) return log.info("No commits yet.");
  const r = git(["log", "-n", "15", "--pretty=format:%h\t%an\t%ar\t%s"]);
  const lines = r.out.split("\n").map((l) => {
    const [h, a, when, ...s] = l.split("\t");
    return `${chalk.yellow(h)}  ${s.join("\t")}  ${chalk.dim(`${a} · ${when}`)}`;
  });
  note(lines.join("\n"), "History");
}

// ───────────────────────────── branches ─────────────────────────────
async function branchFlow(st: RepoStatus): Promise<void> {
  const branches = git(["branch", "--format=%(refname:short)"]).out.split("\n").filter(Boolean);
  const options: Opt[] = [
    { value: "__new", label: "+ Create new branch", hint: `from ${st.branch}` },
    ...branches.map((b) => ({ value: b, label: b, hint: b === st.branch ? "current" : undefined })),
  ];
  const pick = await select({ message: "Branches", options });
  if (isCancel(pick) || pick === st.branch) return;

  if (pick === "__new") {
    const name = await text({
      message: "New branch name",
      placeholder: "feature/login",
      validate: (v) => (v && git(["check-ref-format", "--branch", v.trim()]).ok ? undefined : "Not a valid branch name"),
    });
    if (isCancel(name)) return;
    const r = git(["switch", "-c", name.trim()]);
    return r.ok ? log.success(`Now on ${name.trim()}`) : log.error(clip(r.err));
  }
  const r = git(["switch", pick]);
  r.ok ? log.success(`Switched to ${pick}`) : log.error(clip(r.err) + "\nCommit or stash your changes first.");
}

// ───────────────────────────── pull request ─────────────────────────────
async function prFlow(st: RepoStatus): Promise<void> {
  const remote = remoteName();
  const info = remote ? parseRemote(remoteUrl(remote)) : undefined;
  if (!remote || !info) return log.error("The remote is not a github.com repository.");
  const session = await ensureConnected();
  if (!session) return;

  const base = await getDefaultBranch(session.token, info.owner, info.repo);
  if (st.branch === base) return log.info(`You are on ${base}. Create a feature branch first (Branches → Create).`);
  if (!st.upstream || st.ahead) {
    const go = await confirm({ message: "Branch has unpushed commits. Push first?", initialValue: true });
    if (go !== true) return;
    await pushFlow();
  }

  // Zero-token PR text: title/body come from your commit subjects.
  const range = git(["rev-parse", "--verify", "-q", `origin/${base}`]).ok ? `origin/${base}..HEAD` : "-n10";
  const subjects = git(["log", range, "--pretty=%s"]).out.split("\n").filter(Boolean);
  const title = await text({
    message: "PR title",
    initialValue: subjects.length === 1 ? subjects[0]! : st.branch.replace(/[-_/]+/g, " "),
    validate: (v) => (v?.trim() ? undefined : "Required"),
  });
  if (isCancel(title)) return;
  const body = subjects.slice(0, 20).map((s) => `- ${s}`).join("\n");

  const ok = await confirm({ message: `Open PR  ${st.branch} → ${base}  on ${info.owner}/${info.repo}?`, initialValue: true });
  if (ok !== true) return;
  try {
    const pr = await createPullRequest(session.token, info.owner, info.repo, { title: title.trim(), head: st.branch, base, body });
    log.success(`PR #${pr.number}: ${chalk.cyan(pr.html_url)}`);
  } catch (e) {
    log.error((e as Error).message);
  }
}

// ───────────────────────────── init / publish ─────────────────────────────
const DEFAULT_IGNORE = "node_modules\ndist\nout\n.env\n.env.*\n!.env.example\n*.log\n.DS_Store\n.idea\n";

async function initFlow(): Promise<boolean> {
  const ok = await confirm({ message: "This folder is not a Git repository. Initialize one here?", initialValue: true });
  if (ok !== true) return false;
  let r = git(["init", "-b", "main"]);
  if (!r.ok) r = git(["init"]); // git < 2.28
  if (!r.ok) {
    log.error(clip(r.err));
    return false;
  }
  refreshRoot();
  const ignore = path.join(getRoot(), ".gitignore");
  if (!fs.existsSync(ignore)) {
    const add = await confirm({ message: "No .gitignore found. Create one (node_modules, .env, logs…)?", initialValue: true });
    if (add === true) fs.writeFileSync(ignore, DEFAULT_IGNORE);
  }
  log.success("Initialized empty repository");
  return true;
}

async function publishFlow(): Promise<void> {
  const session = await ensureConnected();
  if (!session) return;
  const name = await text({
    message: "Repository name on GitHub",
    initialValue: path.basename(getRoot()).replace(/[^\w.-]+/g, "-"),
    validate: (v) => (/^[\w.-]+$/.test(v ?? "") ? undefined : "Letters, numbers, - _ . only"),
  });
  if (isCancel(name)) return;
  const vis = await select({
    message: "Visibility",
    options: [
      { value: "private", label: "Private" },
      { value: "public", label: "Public" },
    ],
  });
  if (isCancel(vis)) return;

  const sp = spinner();
  sp.start("Creating repository…");
  try {
    const repo = await createRepo(session.token, name.trim(), { private: vis === "private" });
    git(["remote", "add", "origin", repo.clone_url]);
    sp.stop(chalk.green(`Created ${repo.html_url}`));
  } catch (e) {
    sp.stop(chalk.red("Could not create repository"));
    return log.error((e as Error).message);
  }
  if (!hasCommits()) return log.info("Repo created. Make your first commit, then Push.");
  await pushFlow();
}
