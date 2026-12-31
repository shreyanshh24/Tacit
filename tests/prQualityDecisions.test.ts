import assert from "node:assert/strict";
import { test } from "node:test";
import { decisionCheck } from "../lib/agents/prompts";
import { diffQueries, rankDecisions } from "../lib/agents/prDecisions";

// Build a decision match in the shape loadDecisionContext returns, without the DB.
type Matches = Parameters<typeof decisionCheck>[0];
const match = (over: object = {}): Matches[number] => ({
  ticketKeys: ["CRM360-12"],
  entry: {
    id: 50,
    href: "/decisions?decision=50",
    title: "Gateway owns retries",
    decision: "Remove the client-side retry; the gateway owns retries.",
    outcome: null,
    savedAt: "2026-11-01",
  },
  ...over,
}) as Matches[number];

test("the decision check carries excerpts and adds the linked-ticket caveat only when needed", () => {
  const direct = decisionCheck([match()]);
  assert.match(JSON.stringify(direct.decisions), /Gateway owns retries/);
  assert.doesNotMatch(direct.instructions, /linked Jira ticket/);
  const related = decisionCheck([match({ relatedVia: { from: "CRM360-1", to: "CRM360-12", hops: 1 } })]);
  assert.match(related.instructions, /linked Jira ticket/);
});

test("each changed line stays searchable in a large file, and lock files are skipped", () => {
  const filler = Array.from({ length: 80 }, (_, i) => `+const spacing${i} = ${i};`);
  const queries = diffQueries("Tidy checkout", [
    "diff --git a/src/pay.ts b/src/pay.ts", "--- a/src/pay.ts", "+++ b/src/pay.ts", "@@ -1 +1,90 @@",
    ...filler, "+const maxRetries = 3;", " unchangedContext()", ...filler,
    "diff --git a/package-lock.json b/package-lock.json", "+noise",
  ].join("\n"));
  assert.equal(queries[0], "Tidy checkout");
  const hit = queries.filter(q => q.includes("max Retries"));
  assert.equal(hit.length, 1);
  assert.ok(hit[0].startsWith("src pay.ts") && hit[0].length < 300);
  assert.ok(!queries.some(q => /noise|unchanged/.test(q)));
});

test("ranking uses the closest query and returns best first", async () => {
  const vectors: Record<string, number[]> = { near: [1, 0], far: [0, 1], "A. a": [0.9, 0.1], "B. b": [0.2, 0.3] };
  const ranked = await rankDecisions(
    [{ id: 2, title: "B", decision: "b" }, { id: 1, title: "A", decision: "a" }], ["far", "near"], async t => vectors[t]);
  assert.deepEqual(ranked, [{ id: 1, score: 0.9 }, { id: 2, score: 0.3 }]);
});
