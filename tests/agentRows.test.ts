import assert from "node:assert/strict";
import test from "node:test";
import { agentState, agentTitle, describeAgent, headline, tally } from "../lib/agentRows";
import { ago } from "../lib/dates";
import { MAX_RINGS, pickRings, ringAt, ringRadius, wobble } from "../lib/rings";

const run = (status: string) => ({ id: 1, status, jira_ref: null, pr_ref: null });

test("a row says what the run found, not just that it finished", () => {
  assert.equal(agentState(null, null).label, "Not run yet");
  assert.equal(agentState(run("queued"), null).label, "Waiting");
  assert.equal(agentState(run("running"), null).label, "Working now");
  assert.deepEqual(agentState(run("failed"), { conflicts: [] }).tone, "problem");
  assert.equal(agentState(run("done"), { conflicts: [{ decisionId: 1 }, { decisionId: 2 }] }).label, "2 conflicts");
  assert.equal(agentState(run("done"), { conflicts: [], decisionsChecked: 3 }).label, "No conflicts");
  // Nothing was compared, so the row must not claim there were no conflicts.
  assert.equal(agentState(run("done"), { conflicts: [], decisionsChecked: 0 }).label, "Done");
  assert.equal(agentState(run("done"), { severity: "high" }).label, "High risk");
  assert.equal(agentState(run("done"), { verdict: "fail" }).label, "Tests failed");
});

test("a row keeps every setting the agent was created with", () => {
  const agent = (type: string, config: object, schedule_cron: string | null = null) =>
    describeAgent({ id: 1, name: "x", type, config, schedule_cron } as Parameters<typeof describeAgent>[0]);
  assert.equal(agent("tester", { ticketKey: "SHOP-1", branch: "v2" }), "tests SHOP-1 · on v2");
  assert.equal(agent("pr_quality", { repo: "a/b", decisionDetails: true }), "a/b · explains conflicts on GitHub");
  assert.match(agent("scrum", { folder: "notes" }, "0 9 * * *"), /reads notes · schedule 0 9 \* \* \*/);
});

test("the headline never claims a clean result before anything was checked", () => {
  assert.equal(headline(0, 0), "Nothing has been checked yet");
  assert.equal(headline(0, 2), "Nothing drifts from what you decided");
  assert.equal(headline(0, 0, 3), "No conflicts found");
  assert.match(headline(1, 2), /^One change /);
  assert.match(headline(12, 12), /^12 changes /);
});

test("stored times without a zone are read as UTC", () => {
  const now = Date.parse("2026-12-31T05:10:00Z");
  assert.equal(ago("2026-12-31 05:05:00", now), "5 min ago");
  assert.equal(ago("2026-12-31T05:05:00Z", now), "5 min ago");
  assert.equal(ago("nonsense", now), "");
});

test("old decisions in a conflict keep their ring; replaced ones otherwise drop out", () => {
  const all = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, title: null, decision: "d",
    ts: `2026-01-${String(i + 1).padStart(2, "0")}`, supersededBy: i === 18 ? 20 : null }));
  const ids = pickRings(all, [2]).map(d => d.id);
  assert.equal(ids.length, MAX_RINGS);
  assert.equal(ids[0], 2);
  assert.equal(ids.at(-1), 20);
  assert.ok(!ids.includes(19));
  assert.ok(pickRings(all, [19]).some(d => d.id === 19));
});

test("pointing at a ring finds it, at any moment of its movement", () => {
  for (const time of [0, 7, 300]) for (const i of [0, 3, 8]) for (const a of [0.2, 1.4, 4]) {
    const r = ringRadius(i, 9) * wobble(a, time);
    assert.equal(ringAt(r * Math.cos(a), r * Math.sin(a), 9, time), i);
  }
  assert.equal(ringAt(1.3, 0, 9), -1);
  assert.equal(ringAt(0, 0, 0), -1);
  assert.equal(ringAt(0.4, 0, 1), 0);
});

test("every type names what it works on, and a chosen name wins", () => {
  const title = (type: string, config: object, name = "T", pull?: string) =>
    agentTitle({ id: 1, name, type, config, schedule_cron: null } as Parameters<typeof agentTitle>[0], "T", pull);
  assert.equal(title("pr_quality", { prNumber: 7 }, "T", "Add delivery fee"), "Add delivery fee");
  assert.equal(title("pr_quality", { prNumber: 7 }), "Pull request 7");
  assert.equal(title("pr_security", { baseBranch: "v2" }), "Pull requests into v2");
  assert.equal(title("tester", { ticketKey: "SHOP-1", branch: "v2" }), "SHOP-1 on v2");
  assert.equal(title("scrum", { folder: "data/crm360/01_Meeting_Transcripts" }), "Standups in Meeting Transcripts");
  assert.equal(title("pr_security", {}, "Payments guard"), "Payments guard");
});

test("the bar for a type adds up its agents", () => {
  const done = (result: object | null) => agentState(run("done"), result as Parameters<typeof agentState>[1]);
  assert.equal(tally([done({ conflicts: [{}, {}] }), done({ conflicts: [{}] }), agentState(run("failed"), null), done(null), agentState(null, null)]),
    "3 conflicts, 1 failed, 1 clear, 1 not run yet");
  assert.equal(tally([done({ severity: "low" }), agentState(run("running"), null)]), "1 working, 1 low risk");
});
