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
