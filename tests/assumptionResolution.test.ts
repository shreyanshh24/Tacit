import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { openSqliteFixture } from "./sqliteFixture";
import { preparePlan, assumptionWarnings, resolveAssumption } from "../lib/assumptionChanges";
import { supersedeDecision } from "../lib/decisionVersions";

const { db, close } = openSqliteFixture();
after(close);

function seed() {
  db.exec(`
    DELETE FROM assumption_resolutions; DELETE FROM assumption_dependencies;
    DELETE FROM assumptions; DELETE FROM plans; DELETE FROM decision_versions;
    DELETE FROM decisions; DELETE FROM projects; DELETE FROM members; DELETE FROM teams;
    INSERT INTO teams(id,name) VALUES(1,'T');
    INSERT INTO members(id,team_id,name) VALUES(7,1,'Alex');
    INSERT INTO projects(id,team_id,name) VALUES(100,1,'P'),(200,1,'Other');
    INSERT INTO decisions(id,project_id,title,decision,source_ids,ts) VALUES
      (1,100,'Retry','Retry twice','["PAY-4"]','2026-12-01'),
      (10,100,'Ops','Ops rule','["OPS-7"]','2026-12-01');
  `);
}

// Create a plan whose assumption depends on the PAY-4 decision (#1), then
// supersede #1 so a warning exists on the new current decision. Returns
// {assumptionId, currentId}.
function warnableAssumption(): { assumptionId: number; currentId: number } {
  const save = preparePlan(db, 100, "Plan", "Ship the PAY-4 retry change.");
  save([{ text: "PAY-4 retry policy stays at two attempts", why_load_bearing: "x", risk: "high", stated_or_implicit: "stated" }]);
  const assumptionId = db.prepare("SELECT id FROM assumptions ORDER BY id DESC LIMIT 1").pluck().get() as number;
  const r = supersedeDecision(db, 100, 7, { id: 1, reason: "one retry", text: "Retry once" }) as { decisionId: number };
  return { assumptionId, currentId: r.decisionId };
}

beforeEach(seed);

test("a warning starts unresolved, then carries the human resolution", () => {
  const { assumptionId, currentId } = warnableAssumption();
  const before = assumptionWarnings(db, 100).get(currentId) ?? [];
  assert.equal(before.length, 1);
  assert.equal(before[0].resolution, null);

  const res = resolveAssumption(db, 100, { assumptionId, decisionId: currentId, status: "valid", memberId: 7 });
  assert.equal(res.status, 200);

  const after = assumptionWarnings(db, 100).get(currentId)!;
  assert.equal(after[0].resolution?.status, "valid");
  assert.equal(after[0].resolution?.reviewedBy, "Alex");
  assert.ok(after[0].resolution?.reviewedAt);
});

test("resolution is sticky across an unrelated decision change (no re-warn)", () => {
  const { assumptionId, currentId } = warnableAssumption();
  resolveAssumption(db, 100, { assumptionId, decisionId: currentId, status: "valid", memberId: 7 });

  // Supersede a DIFFERENT decision (#10 / OPS-7). The PAY-4 assumption's chain
  // is untouched, so it must stay resolved.
  supersedeDecision(db, 100, 7, { id: 10, reason: "cosmetic", text: "Ops rule, reworded" });

  assert.equal(assumptionWarnings(db, 100).get(currentId)![0].resolution?.status, "valid");
});

test("resolution reopens when the SAME decision changes again", () => {
  const { assumptionId, currentId } = warnableAssumption();
  resolveAssumption(db, 100, { assumptionId, decisionId: currentId, status: "valid", memberId: 7 });

  const r2 = supersedeDecision(db, 100, 7, { id: currentId, reason: "changed again", text: "Retry zero" }) as { decisionId: number };
  const reopened = assumptionWarnings(db, 100).get(r2.decisionId)!;
  assert.equal(reopened.length, 1);
  assert.equal(reopened[0].resolution, null, "advancing the chain must reopen the warning");
  assert.equal(reopened[0].assumptionId, assumptionId);
});

test("a stale submission against a decision that has moved is rejected", () => {
  const { assumptionId, currentId } = warnableAssumption();
  supersedeDecision(db, 100, 7, { id: currentId, reason: "changed again", text: "Retry zero" });
  // currentId is no longer the live successor.
  const res = resolveAssumption(db, 100, { assumptionId, decisionId: currentId, status: "valid", memberId: 7 });
  assert.equal(res.status, 409);
});

test("an assumption not in this project is not found", () => {
  warnableAssumption();
  assert.equal(resolveAssumption(db, 100, { assumptionId: 99999, decisionId: 1, status: "valid", memberId: 7 }).status, 404);
});

test("duplicate clicks are idempotent and a status change is recorded", () => {
  const { assumptionId, currentId } = warnableAssumption();
  assert.equal(resolveAssumption(db, 100, { assumptionId, decisionId: currentId, status: "valid", memberId: 7 }).status, 200);
  assert.equal(resolveAssumption(db, 100, { assumptionId, decisionId: currentId, status: "valid", memberId: 7 }).status, 200);
  assert.equal(db.prepare("SELECT count(*) FROM assumption_resolutions").pluck().get(), 1);

  assert.equal(resolveAssumption(db, 100, { assumptionId, decisionId: currentId, status: "invalid", memberId: 7 }).status, 200);
  assert.equal(assumptionWarnings(db, 100).get(currentId)![0].resolution?.status, "invalid");
  assert.equal(db.prepare("SELECT count(*) FROM assumption_resolutions").pluck().get(), 1);
});

test("resolution checks ownership and the live version inside the write transaction", () => {
  const { assumptionId, currentId } = warnableAssumption();
  const prepare = db.prepare.bind(db);
  let protectedRead = false;
  db.prepare = ((sql: string) => {
    if (sql.includes("SELECT 1 FROM assumptions a")) protectedRead = db.inTransaction;
    return prepare(sql);
  }) as typeof db.prepare;
  try {
    assert.equal(resolveAssumption(db,100,{assumptionId,decisionId:currentId,status:"valid",memberId:7}).status,200);
    assert.equal(protectedRead,true);
  } finally { db.prepare = prepare; }
});
