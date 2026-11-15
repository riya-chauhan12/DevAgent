import chalk from "chalk";

const COLORS: Record<string, (s: string) => string> = {
  A: chalk.green,
  M: chalk.yellow,
  D: chalk.red,
  R: chalk.cyan,
  C: chalk.cyan,
  T: chalk.magenta,
  U: chalk.red,
  "?": chalk.gray,
};
export const codeLabel = (c: string) => (COLORS[c] ?? chalk.white)(c);

// Files that should almost never be committed.
const SECRET_RE = /(^|\/)(\.env(\..*)?|.*\.pem|.*\.key|id_rsa|id_ed25519|credentials\.json)$/i;
export const isSensitive = (p: string) => SECRET_RE.test(p) && !/\.env\.example$/i.test(p);

/** Colour a unified diff and cap it so it never floods the terminal. */
export function colorDiff(patch: string, maxLines = 120): string {
  const lines = patch.split("\n");
  const shown = lines.slice(0, maxLines).map((l) => {
    if (l.startsWith("+++") || l.startsWith("---")) return chalk.bold(l);
    if (l.startsWith("+")) return chalk.green(l);
    if (l.startsWith("-")) return chalk.red(l);
    if (l.startsWith("@@")) return chalk.cyan(l);
    return chalk.dim(l);
  });
  if (lines.length > maxLines) shown.push(chalk.dim(`… ${lines.length - maxLines} more lines`));
  return shown.join("\n");
}
