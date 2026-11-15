import chalk from "chalk";
import { git } from "./exec";
import { codeLabel } from "./ui";

export interface FileEntry {
  path: string;
  code: string; // M A D R C T
}
export interface RepoStatus {
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  staged: FileEntry[];
  unstaged: FileEntry[];
  untracked: string[];
  conflicted: string[];
}

/** One `git status` call, parsed (porcelain v2 + NUL separated = safe for odd file names). */
export function readStatus(): RepoStatus {
  const s: RepoStatus = {
    branch: "(unknown)",
    ahead: 0,
    behind: 0,
    staged: [],
    unstaged: [],
    untracked: [],
    conflicted: [],
  };
  const r = git(["status", "--porcelain=v2", "--branch", "-z"]);
  if (!r.ok) return s;

  const tokens = r.out.split("\0").filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.startsWith("# branch.head ")) s.branch = t.slice(14);
    else if (t.startsWith("# branch.upstream ")) s.upstream = t.slice(18);
    else if (t.startsWith("# branch.ab ")) {
      const m = t.match(/\+(\d+) -(\d+)/);
      if (m) {
        s.ahead = Number(m[1]);
        s.behind = Number(m[2]);
      }
    } else if (t.startsWith("1 ") || t.startsWith("2 ")) {
      const isRename = t.startsWith("2 ");
      const parts = t.split(" ");
      const xy = parts[1] ?? "..";
      const path = parts.slice(isRename ? 9 : 8).join(" ");
      if (isRename) i++; // next token is the original path
      if (xy[0] !== ".") s.staged.push({ path, code: xy[0]! });
      if (xy[1] !== ".") s.unstaged.push({ path, code: xy[1]! });
    } else if (t.startsWith("u ")) {
      s.conflicted.push(t.split(" ").slice(10).join(" "));
    } else if (t.startsWith("? ")) {
      s.untracked.push(t.slice(2));
    }
  }
  return s;
}

const LIST_CAP = 6;
function group(title: string, rows: string[]): string[] {
  if (!rows.length) return [];
  const out = [chalk.bold(title), ...rows.slice(0, LIST_CAP).map((r) => "  " + r)];
  if (rows.length > LIST_CAP) out.push(chalk.dim(`  … +${rows.length - LIST_CAP} more`));
  return out;
}

/** Compact dashboard text for clack's note(). */
export function renderStatus(s: RepoStatus): { title: string; body: string } {
  const sync = s.upstream
    ? `${chalk.dim("⇄")} ${chalk.cyan(s.upstream)} ${s.ahead ? chalk.green(`↑${s.ahead}`) : ""} ${s.behind ? chalk.yellow(`↓${s.behind}`) : ""}`.trimEnd()
    : chalk.dim("(no upstream yet)");
  const lines = [`${chalk.bold.magenta(s.branch)}  ${sync}`];

  const dirty = s.staged.length + s.unstaged.length + s.untracked.length + s.conflicted.length;
  if (!dirty) {
    lines.push(chalk.green("✔ working tree clean"));
  } else {
    lines.push(
      [
        s.staged.length && chalk.green(`● ${s.staged.length} staged`),
        s.unstaged.length && chalk.yellow(`✎ ${s.unstaged.length} modified`),
        s.untracked.length && chalk.gray(`+ ${s.untracked.length} untracked`),
        s.conflicted.length && chalk.red(`✖ ${s.conflicted.length} conflicts`),
      ]
        .filter(Boolean)
        .join("   "),
    );
    lines.push(
      "",
      ...group("Staged", s.staged.map((e) => `${codeLabel(e.code)} ${e.path}`)),
      ...group("Changes", s.unstaged.map((e) => `${codeLabel(e.code)} ${e.path}`)),
      ...group("Untracked", s.untracked.map((p) => `${codeLabel("?")} ${p}`)),
      ...group("Conflicts", s.conflicted.map((p) => `${codeLabel("U")} ${p}`)),
    );
  }
  return { title: "Repository", body: lines.join("\n") };
}
