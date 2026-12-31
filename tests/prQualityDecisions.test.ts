import assert from "node:assert/strict";
import { test } from "node:test";
import { qualityDecisionContext } from "../lib/agents/prompts";

// Build a decision match in the shape loadDecisionContext returns, without the DB.
type Matches = Parameters<typeof qualityDecisionContext>[0];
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

test("qualityDecisionContext is a no-op with no decisions", () => {
  assert.deepEqual(qualityDecisionContext([]), { guidance: "", decisions: [] });
});

test("qualityDecisionContext asks for contradiction flags and carries decision excerpts", () => {
  const ctx = qualityDecisionContext([match()]);
  assert.match(ctx.guidance, /SAVED PROJECT DECISIONS/);
  assert.match(ctx.guidance, /contradict/i);
  assert.equal(ctx.decisions.length, 1);
  assert.match(JSON.stringify(ctx.decisions), /Gateway owns retries/);
  // No linked-ticket caveat unless a match arrived via a related Jira path.
  assert.doesNotMatch(ctx.guidance, /linked Jira ticket/);
});

test("qualityDecisionContext adds the linked-ticket caveat only for related matches", () => {
  const ctx = qualityDecisionContext([match({ relatedVia: { from: "CRM360-1", to: "CRM360-12", hops: 1 } })]);
  assert.match(ctx.guidance, /linked Jira ticket/);
});
