import assert from "node:assert/strict";
import { after, test } from "node:test";
import { openSqliteFixture } from "./sqliteFixture";
import { queueOutcome, outcomeContext, type Candidate } from "../lib/agents/testOutcomes";

const { db, close } = openSqliteFixture();
after(close);
db.exec("INSERT INTO agents(id,project_id,type) VALUES(1,100,'tester'); INSERT INTO agent_runs(id,agent_id,status) VALUES(1,1,'done'),(2,1,'done')");

const base: Omit<Candidate, "commit"> = {
  verdict: "pass",
  tests: [{ name: "charges ₹500 orders", status: "passed" }],
  command: "npx jest --json",
  ticket: "PAY-4",
  branch: "main",
  repo: "acme/shop",
};

test("approved test evidence is anchored to the commit it ran against", () => {
  db.exec("DELETE FROM test_outcomes");
  const sha = "a1b2c3d4".repeat(5); // 40 hex chars
  queueOutcome(db, 100, 1, { ...base, commit: sha });
  assert.equal(
    db.prepare("SELECT commit_sha FROM test_outcomes WHERE run_id = 1").pluck().get(),
    sha
  );
  db.exec("UPDATE test_outcomes SET status = 'approved'");

  const ctx = outcomeContext(db, 100, ["PAY-4"]);
  assert.match(ctx, /asOfCommit/);
  assert.match(ctx, new RegExp(sha));
  assert.match(ctx, /recorded against a specific commit/);
});

test("a run with no recorded commit degrades to a null anchor, not a fabricated one", () => {
  db.exec("DELETE FROM test_outcomes");
  queueOutcome(db, 100, 2, { ...base }); // commit undefined
  assert.equal(
    db.prepare("SELECT commit_sha FROM test_outcomes WHERE run_id = 2").pluck().get(),
    null
  );
  db.exec("UPDATE test_outcomes SET status = 'approved'");
  assert.match(outcomeContext(db, 100, ["PAY-4"]), /"asOfCommit":null/);
});
