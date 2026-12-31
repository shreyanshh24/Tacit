import { prSecurityPrompt } from "./prompts";

const PART_CHARS = 24000;
const MAX_PARTS = 8;
const levels = ["none", "low", "medium", "high", "critical"];

export interface DiffPart { files: string[]; text: string }
export interface Finding { title?: string; severity?: string; location?: string; detail?: string; fix?: string }
interface Review { severity: string; summary: string; findings: Finding[]; comment: string }

/** Split a diff between files, or between lines when one file is too large. */
export function splitDiff(diff: string, size = PART_CHARS): DiffPart[] {
  const pieces: { file: string; text: string }[] = [];
  for (const text of diff.split(/^(?=diff --git )/m)) {
    if (!text.trim()) continue;
    const file = /^diff --git .* "?b\/(.+?)"?\r?$/m.exec(text)?.[1] ?? "unnamed file";
    if (text.length <= size) { pieces.push({ file, text }); continue; }
    // Repeat the file header so every piece still says what it belongs to.
    const at = text.search(/^@@/m);
    const header = at > 0 && at < size / 2 ? text.slice(0, at) : "";
    const room = size - header.length;
    let rest = text.slice(header.length);
    while (rest) {
      const newline = rest.lastIndexOf("\n", room - 1);
      const end = rest.length <= room ? rest.length : newline > 0 ? newline + 1 : room;
      pieces.push({ file, text: header + rest.slice(0, end) });
      rest = rest.slice(end);
    }
  }
  const parts: DiffPart[] = [];
  for (const { file, text } of pieces) {
    const last = parts.at(-1);
    if (last && last.text.length + text.length <= size) {
      last.text += text;
      if (!last.files.includes(file)) last.files.push(file);
    } else parts.push({ files: [file], text });
  }
  return parts;
}

/** An unreadable answer must fail the run. It is not the same as finding nothing. */
function readReview(value: unknown): Review {
  const v = value as Partial<Review> | null;
  if (!v || !Array.isArray(v.findings) || v.findings.some(f => !f || typeof f !== "object") ||
      typeof v.comment !== "string" || !v.comment.trim())
    throw new Error("The security review returned no usable result. Nothing was posted. Run it again.");
  const found = [v.severity, ...v.findings.map(f => f.severity)].map(s => levels.indexOf(String(s ?? "").toLowerCase()));
  return { findings: v.findings, comment: v.comment.trim(), summary: typeof v.summary === "string" ? v.summary : "",
    severity: levels[Math.max(v.findings.length ? 1 : 0, ...found)] };
}

export async function reviewSecurity(opts: {
  prNumber: number; branch: string; diff: string; inlineOnly: boolean;
  ask: (prompt: string) => Promise<unknown>; phase: (message: string) => void; checkpoint: () => Promise<void>;
}) {
  const all = splitDiff(opts.diff);
  if (!all.length) throw new Error("No diff to review.");
  const parts = all.slice(0, MAX_PARTS);
  const skipped = [...new Set(all.slice(MAX_PARTS).flatMap(p => p.files))];
  const files = new Set(all.flatMap(p => p.files)).size;
  const reviews: Review[] = [];
  for (const [i, part] of parts.entries()) {
    if (parts.length > 1) opts.phase(`Reviewing part ${i + 1} of ${parts.length}`);
    await opts.checkpoint();
    reviews.push(readReview(await opts.ask(prSecurityPrompt({
      prNumber: opts.prNumber, branch: opts.branch, inlineOnly: opts.inlineOnly, diff: part.text,
      part: parts.length > 1 ? `part ${i + 1} of ${parts.length}` : undefined,
    }))));
  }
  const findings = reviews.flatMap(r => r.findings);
  const severity = levels[Math.max(...reviews.map(r => levels.indexOf(r.severity)))];
  const name = (file: string) => "`" + file.replace(/[`\r\n]/g, "") + "`";
  const list = (names: string[]) => names.slice(0, 20).map(name).join(", ") + (names.length > 20 ? ` and ${names.length - 20} more` : "");
  const count = `${findings.length} finding${findings.length === 1 ? "" : "s"}`;
  const summary = skipped.length
    ? `Partial review: ${count} in the part that was read. ${skipped.length} of ${files} files were not fully reviewed.`
    : parts.length > 1 ? `${count} across ${files} files, reviewed in ${parts.length} parts.` : reviews[0].summary;
  const comment = [
    ...(skipped.length ? [`**Partial review.** This pull request is too large to check completely. Not fully reviewed: ${list(skipped)}. Split it, or review these files another way.`] : []),
    ...(parts.length === 1 ? [reviews[0].comment]
      : reviews.map((r, i) => `### Part ${i + 1} of ${parts.length}: ${list(parts[i].files)}\n\n${r.comment}`)),
    ...(parts.length > 1 ? ["_Reviewed in separate parts, so a problem that spans files in different parts can be missed._"] : []),
  ].join("\n\n");
  return { severity, summary, findings, comment, ...(skipped.length ? { partial: true } : {}) };
}
