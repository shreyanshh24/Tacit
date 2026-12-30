import assert from "node:assert/strict";
import { test } from "node:test";
import { labeledCases, missingPhrases, pad, distractors } from "../scripts/evalCorpus";

test("missingPhrases finds absent phrases, case-insensitively", () => {
  assert.deepEqual(missingPhrases("The pgvector migration is before the private beta", ["pgvector", "PRIVATE BETA"]), []);
  assert.deepEqual(missingPhrases("SQLite only", ["pgvector", "SQLite"]), ["pgvector"]);
});

test("pad lengthens text past the target without losing the original", () => {
  const out = pad("Seed fact.", 1200);
  assert.ok(out.startsWith("Seed fact."));
  assert.ok(Buffer.byteLength(out) >= 1200);
});

test("distractors are distinct and don't collide with case source ids", () => {
  const d = distractors(40);
  assert.equal(new Set(d.map((x) => x.sourceId)).size, 40);
  assert.ok(d.every((x) => x.sourceId.startsWith("NOISE-")));
});

test("every labelled case's required facts actually exist in its own seed docs", () => {
  for (const c of labeledCases()) {
    const corpus = c.docs.map((d) => d.content).join("\n");
    const missing = missingPhrases(corpus, c.mustRetrieve);
    assert.deepEqual(missing, [], `case ${c.name} requires facts absent from its docs: ${missing.join(", ")}`);
    assert.ok(c.question && c.docs.length >= 1 && c.mustRetrieve.length >= 1);
  }
});

test("concurrency measures loopback requests and event loop stalls separately", async () => {
  const { measureHttpLoad } = await import("../scripts/httpLoad");
  let calls = 0;
  const stats = await measureHttpLoad(() => { calls++; }, 3, 2);
  assert.equal(calls, 6);
  assert.equal(stats.requests.length, 6);
  assert.equal(stats.rounds.length, 2);
  assert.ok(Number.isFinite(stats.eventLoopDelayP95Ms));
});

test("HTTP benchmark waits for asynchronous scan completion", async () => {
  const { measureHttpLoad } = await import("../scripts/httpLoad");
  const stats = await measureHttpLoad(() => new Promise(resolve => setTimeout(resolve, 25)), 2, 1);
  assert.ok(stats.scans.every(n => n >= 20));
  assert.equal(stats.scans.length, 2);
});

test("one shared corpus covers all five baseline questions and ten new scenarios exactly once", () => {
  const cases = labeledCases();
  assert.equal(new Set(cases.map(c=>c.name)).size, cases.length);
  assert.equal(new Set(cases.map(c=>c.question)).size, cases.length);
  for (const name of ["current-policy","historical-comparison","conflicting-policy","false-premise","missing-budget",
    "exact-ticket","sibling-project","quarantine","stale-version","two-sources","inclusive-boundary",
    "rollout-status","ownership","explicit-negation","paraphrased-recall"]) {
    assert.ok(cases.some(c=>c.name===name),name);
  }
});

test("the shared fixture keeps conflicting copies separate and detects forbidden retrieval", async () => {
  const { evaluationDocs, retrievalIssues } = await import("../scripts/evalCorpus");
  const docs = evaluationDocs();
  const c = labeledCases().find(row=>row.name==="sibling-project")!;
  const copies = docs.filter(d=>d.sourceId==="OPS-42");
  assert.equal(copies.length,2);
  assert.deepEqual(retrievalIssues(c,c.docs),[]);
  assert.ok(retrievalIssues(c,copies).length);
  assert.ok(retrievalIssues(c,[{...c.docs[0],sourceId:"UNRELATED"}]).length);
  for(const control of docs.filter(d=>d.excluded)) {
    assert.ok(retrievalIssues(c,[...c.docs,control]).length,control.sourceId);
  }
});
