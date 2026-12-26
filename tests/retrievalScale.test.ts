import assert from "node:assert/strict";
import { test } from "node:test";
import { openSqliteFixture } from "./sqliteFixture";
import { latencyStats, seedScale, checkLookup } from "../scripts/scrumBenchmark";
import { findScrumDecisionMemory } from "../lib/agents/scrumDecisionMemory";

test("nearest-rank p95 includes slow samples and median averages the middle pair", () => {
  const samples = Array.from({length: 100}, (_, i) => 100 - i);
  assert.deepEqual(latencyStats(samples), { medianMs: 50.5, p95Ms: 95 });
  assert.equal(samples[0], 100);
  assert.throws(() => latencyStats([]));
});

test("scale fixture counts exact links and checks the real prompt, isolation and exclusions", () => {
  const fixture = openSqliteFixture();
  try {
    const {db} = fixture;
    assert.throws(() => seedScale(db, 0));
    seedScale(db, 1000);
    assert.equal(db.prepare("SELECT sum(json_array_length(source_ids)) FROM decisions").pluck().get(), 1000);
    assert.throws(() => seedScale(db, 1000));
    const lookup = (key:string) => findScrumDecisionMemory(db, 100, [key]);
    const hits = lookup("PAY-4");
    assert.deepEqual(hits.map(h => h.entry.id), [8,7,6,5,4,3,2,1]);
    assert.ok(checkLookup("PAY-4", hits).promptBytes > 0);
    assert.equal(checkLookup("MISS-1",lookup("MISS-1")).promptBytes, 0);
    assert.throws(() => checkLookup("PAY-4", hits.slice(1)));
    const foreign = findScrumDecisionMemory(db,101,["PAY-4"]);
    assert.equal(foreign.length, 1);
    assert.throws(() => checkLookup("PAY-4", [...foreign, ...hits.slice(1)]));
    db.prepare("UPDATE documents SET quarantined_at=NULL WHERE id=90").run();
    assert.throws(() => checkLookup("PAY-4", lookup("PAY-4")));
  } finally { fixture.close(); }
});
