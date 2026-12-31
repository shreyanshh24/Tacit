import assert from "node:assert/strict";
import test from "node:test";
import { decidedBy, groupDecisions, searchDecisions } from "../lib/decisionGroups";
import { dayName } from "../lib/dates";

const d = (id: number, more: object = {}) => ({ id, title: "Rule " + id, decision: "Text " + id, ts: "2026-01-0" + (id % 9 + 1), ...more });
const all = [
  d(1, { decision: "Free shipping from 500", supersededBy: 3 }),
  d(3, { decision: "Free shipping from 700", replaces: 1, supersededBy: 7, changedAt: "2026-03-01 10:00:00" }),
  d(7, { decision: "Free shipping from 999", replaces: 3, changedAt: "2026-05-01 10:00:00", changedByName: "Asha" }),
  d(4, { source_ids: ["PAY-4"] }),
];

test("earlier versions sit under the one in force, newest first", () => {
  const groups = groupDecisions(all);
  assert.deepEqual(groups.map(g => [g.current.id, g.earlier.map(e => e.id)]), [[7, [3, 1]], [4, []]]);
});

test("a broken or circular link never hides a decision", () => {
  const ids = (rows: ReturnType<typeof d>[]) => groupDecisions(rows).flatMap(g => [g.current.id, ...g.earlier.map(e => e.id)]).sort();
  assert.deepEqual(ids([d(1, { supersededBy: 99 }), d(2, { replaces: 98 })]), [1, 2]);
  assert.deepEqual(ids([d(1, { replaces: 2, supersededBy: 2 }), d(2, { replaces: 1, supersededBy: 1 })]), [1, 2]);
});

test("search looks in every version, ticket and person, and needs every word", () => {
  const find = (q: string) => searchDecisions(groupDecisions(all), q).map(g => g.current.id);
  assert.deepEqual(find("shipping 500"), [7]);
  assert.deepEqual(find("pay-4"), [4]);
  assert.deepEqual(find("asha"), [7]);
  assert.deepEqual(find("shipping pay-4"), []);
  assert.equal(find("  ").length, 2);
});

test("the person comes from the record, never a guess", () => {
  assert.equal(decidedBy(d(1, { savedByName: "Dev", people: [{ name: "Asha" }] })), "Dev");
  assert.equal(decidedBy(d(1, { people: [{ name: "Asha" }, { name: "Ravi" }] })), "Asha and Ravi");
  assert.equal(decidedBy(d(1)), null);
});

test("days are named from today, and a bare date keeps its own day", () => {
  const now = new Date(2026, 11, 31, 9);
  assert.equal(dayName("2026-12-31", now), "Today");
  assert.equal(dayName("2026-12-30", now), "Yesterday");
  assert.equal(dayName("2026-12-01", now), "1 Dec 2026");
  assert.equal(dayName(null, now), "No date");
});
