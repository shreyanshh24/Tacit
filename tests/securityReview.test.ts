import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewSecurity, splitDiff } from "../lib/agents/securityReview";

const file = (name: string, lines: number, last = "") =>
  `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -0,0 +1,${lines} @@\n` +
  Array.from({ length: lines }, (_, i) => `+const value${i} = ${i};\n`).join("") + last;
const clean = { severity: "none", summary: "Clean.", findings: [], comment: "No issues." };
function review(diff: string, answer: (prompt: string) => unknown) {
  const prompts: string[] = [];
  return { prompts, result: reviewSecurity({ prNumber: 1, branch: "x", diff, inlineOnly: true, phase() {}, checkpoint: async () => {},
    ask: async prompt => { prompts.push(prompt); return answer(prompt); } }) };
}

test("splitting keeps every changed line and labels each piece of a large file", () => {
  const parts = splitDiff(file("a.ts", 20) + file("big.ts", 400) + file("z.ts", 5), 2000);
  const lines = parts.flatMap(p => p.text.split("\n")).filter(l => l.startsWith("+const"));
  assert.equal(lines.length, 425);
  assert.ok(parts.every(p => p.text.length <= 2000 && p.text.startsWith("diff --git ")));
  assert.deepEqual([...new Set(parts.flatMap(p => p.files))], ["a.ts", "big.ts", "z.ts"]);
  assert.equal(splitDiff("+ no header")[0].files[0], "unnamed file");
  const minified = splitDiff("diff --git a/m.js b/m.js\n@@ -1 +1 @@\n+" + "x".repeat(5000), 2000);
  assert.equal(minified.reduce((sum, p) => sum + p.text.split("x").length - 1, 0), 5000);
});

test("a problem at the end of a large pull request is reviewed and sets the severity", async () => {
  const { prompts, result } = review(file("a.ts", 2000, "+db.query('select ' + input);\n"), prompt => prompt.includes("db.query")
    ? { severity: "none", findings: [{ title: "SQL injection", severity: "high" }], comment: "Injection." } : clean);
  const r = await result;
  assert.ok(prompts.length > 1);
  assert.match(prompts[0], /do not claim the whole pull request is safe/);
  assert.equal(r.severity, "high");
  assert.equal(r.findings.length, 1);
  assert.match(r.comment, /Injection\./);
  assert.equal(r.partial, undefined);
});

test("anything left out is named instead of being reported as clean", async () => {
  const { prompts, result } = review(file("huge.ts", 12000) + file("last.ts", 3), () => clean);
  const r = await result;
  assert.equal(prompts.length, 8);
  assert.equal(r.partial, true);
  assert.match(r.comment, /^\*\*Partial review\.\*\*[^]*`huge\.ts`, `last\.ts`/);
  assert.match(r.summary, /not fully reviewed/);
});

test("small reviews are posted as written and unreadable answers fail", async () => {
  assert.deepEqual(await review(file("a.ts", 2), () => clean).result, { severity: "none", summary: "Clean.", findings: [], comment: "No issues." });
  for (const bad of [null, {}, { findings: [] }, { findings: "none", comment: "x" }, { findings: [null], comment: "x" }])
    await assert.rejects(review(file("a.ts", 2), () => bad).result, /no usable result/);
});
