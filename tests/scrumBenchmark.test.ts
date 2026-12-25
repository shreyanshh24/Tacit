import assert from "node:assert/strict";
import { test } from "node:test";
import { openSqliteFixture } from "./sqliteFixture";
import { score, baseline } from "../scripts/scrumBenchmark";

test("score counts decision IDs once per standup and reports both kinds of error", () => {
  const report = score([
    { name: "one", expected: [1, 2], actual: [1, 1] },
    { name: "empty", expected: [], actual: [] },
    { name: "wrong", expected: [], actual: [3] },
  ]);
  assert.equal(report.precision, 0.5);
  assert.equal(report.recall, 0.5);
  assert.deepEqual(report.errors, [
    { name: "one", missed: [2], unexpected: [] },
    { name: "wrong", missed: [], unexpected: [3] },
  ]);
  assert.equal(score([]).precision, null);
  assert.equal(score([]).recall, null);
});

test("exact lookup misses only the related ticket and never returns excluded decisions", () => {
  const fixture = openSqliteFixture();
  try {
    const rows = baseline(fixture.db);
    assert.ok(rows.length >= 7);
    assert.deepEqual(score(rows).errors, [
      { name: "related ticket", missed: [11], unexpected: [] },
    ]);
    assert.equal(score(rows).precision, 1);
  } finally {
    fixture.close();
  }
});
