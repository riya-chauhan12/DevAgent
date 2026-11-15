// The ONLY place Git mode calls the LLM: writing a commit message.
// Token budget per call: ~1k input, <=100 output, single request, no tool loop.
import { generateText } from "ai";
import { getLightModel } from "../../ai/ai.config";
import { git } from "./exec";

// Never send these to the model: huge, no signal.
const EXCLUDES = [
  ":(exclude)*.lock",
  ":(exclude)package-lock.json",
  ":(exclude)pnpm-lock.yaml",
  ":(exclude)*.min.*",
  ":(exclude)*.map",
  ":(exclude)*.svg",
];

const DIFF_BUDGET = 3500; // characters (~900 tokens) for the whole diff
const LINE_CAP = 160;

/** Keep only +/- lines, cap each line, and split the budget evenly across files. */
function compactDiff(raw: string): string {
  const files = raw.split(/^diff --git /m).filter(Boolean);
  if (!files.length) return "";
  const per = Math.max(300, Math.floor(DIFF_BUDGET / files.length));
  return files
    .map((f) => {
      const lines = f.split("\n");
      const name = (lines[0] ?? "").split(" b/")[1] ?? "?";
      const body = lines
        .filter(
          (l) => (l.startsWith("+") && !l.startsWith("+++")) || (l.startsWith("-") && !l.startsWith("---")),
        )
        .map((l) => (l.length > LINE_CAP ? l.slice(0, LINE_CAP) + "…" : l))
        .join("\n");
      const text = `# ${name}\n${body}`;
      return text.length > per ? text.slice(0, per) + "\n…" : text;
    })
    .join("\n");
}

export async function suggestCommitMessage(): Promise<string | undefined> {
  const stat = git(["diff", "--cached", "--stat=70", "--no-color"]).out.split("\n").slice(0, 15).join("\n");
  if (!stat) return undefined;
  const raw = git(["diff", "--cached", "-U0", "--no-color", "--", ".", ...EXCLUDES]).out;
  const diff = compactDiff(raw);
  const recent = git(["log", "-3", "--pretty=%s"]).out; // lets the model copy your commit style

  try {
    const { text } = await generateText({
      model: getLightModel(),
      temperature: 0,
      maxOutputTokens: 100,
      system:
        "Write ONE git commit subject: imperative mood, max 60 chars, no trailing period, no quotes. " +
        "Match the style of the recent subjects if any. Output only the subject line.",
      prompt: `Recent subjects:\n${recent || "(none)"}\n\nFiles:\n${stat}\n\nChanges:\n${diff || "(binary or generated files only)"}`,
    });
    const line = text.trim().split("\n")[0]?.replace(/^["'`]+|["'`.]+$/g, "").trim();
    return line ? line.slice(0, 72) : undefined;
  } catch {
    return undefined; // offline / bad key: caller falls back to manual
  }
}
