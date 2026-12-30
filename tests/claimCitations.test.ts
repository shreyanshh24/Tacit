import { test } from "node:test";
import assert from "node:assert/strict";
import { citeClaims } from "../lib/claimCitations";

const pair = { original:"PLAN-A", current:"PLAN-B", reason:"concurrent writes",
  originalText:"Wait for multiple organizations.", currentText:"Migrate early due to concurrent writes." };

async function render(parts: string[], links = [pair]) {
  async function* chunks() { yield* parts; }
  let out = "";
  for await (const part of citeClaims(chunks(),links)) out += part;
  return out;
}

test("repair only the sentence with the misplaced change reason, even across chunks", async () => {
  const input = "Wait for multiple organizations [PLAN-A]. We changed for concurrent writes [PLAN-A].";
  assert.equal(await render([input.slice(0,-4),input.slice(-4)]),
    "Wait for multiple organizations [PLAN-A]. We changed for concurrent writes [PLAN-B].");
});

test("one comparison can cite both documents without duplicating existing evidence", async () => {
  const claim = "We originally waited for multiple organizations but changed for concurrent writes";
  assert.equal(await render([claim+" [PLAN-A]."]),claim+" [PLAN-A, PLAN-B].");
  assert.equal(await render([claim+" [PLAN-A, PLAN-B]."]),claim+" [PLAN-A, PLAN-B].");
});

test("do not infer a citation from an unrelated, ambiguous or unsupported document", async () => {
  const text = "Changed due to concurrent writes [PLAN-A].";
  for (const pairs of [[], [pair,{...pair,current:"PLAN-C"}], [{...pair,currentText:"no evidence"}]]) {
    assert.ok(!(await render([text],pairs)).includes("PLAN-B"));
  }
  assert.equal(await render(["Original plan [PLAN-A]."]), "Original plan [PLAN-A].");
});

test("the alpha example preserves the old policy and credits its revision for the new rationale", async () => {
  const line = "The original plan was to wait until multiple organizations, but this changed to address concurrent writes [PLAN-A].";
  assert.equal(await render([line],[{...pair,currentText:"SQLite cannot handle the concurrent write workloads."}]),
    line.replace("[PLAN-A]", "[PLAN-A, PLAN-B]"));
});

test("never silently move citations for a negated rationale", async () => {
  const line = "The policy was not changed because of concurrent writes [PLAN-A].";
  assert.equal(await render([line]),line);
});

test("a Gemini history label can only link to a matching saved document", async () => {
  const line = "This change was made to support the concurrent write workloads [DECISION HISTORY].";
  assert.equal(await render([line]),line.replace("[DECISION HISTORY]","[PLAN-B]"));
  assert.equal(await render([line],[]),line.replace("[DECISION HISTORY]","(source unverified)"));
});

test("remove invented citation chips while retaining real IDs including filenames with commas", async () => {
  const output = citeClaims((async function* (){yield "The old plan [roadmap, v1.md]. Updated [FAKE-77].";})(),[],["roadmap, v1.md"]);
  let answer = "";
  for await (const text of output) answer += text;
  assert.equal(answer,"The old plan [roadmap, v1.md]. Updated (source unverified).");
});

test("a reason attributed only to decision history gets the matching revision when available", async () => {
  const line = "**Reason for change:** This change was made to accommodate the concurrent write workloads expected during the private beta, as noted in the decision history.";
  assert.equal(await render([line]),line.slice(0,-1)+" [PLAN-B].");
  assert.equal(await render([line],[]),line);
});

test("cite the recorded driver of a decision shift even when Gemini repeats it", async () => {
  const line = "Decision history confirms this shift was driven by the need to support concurrent writes.";
  assert.equal(await render([line.slice(0,40),line.slice(40)]),line.replace(".", " [PLAN-B]."));
  const unrelated = "Decision history mentions a shift in concurrent writes.";
  assert.equal(await render([unrelated]),unrelated);
});
