import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { agentProviderLabel } from "../lib/agents/provider";

const original = process.env.AGENT_PROVIDER;
afterEach(() => { if (original === undefined) delete process.env.AGENT_PROVIDER; else process.env.AGENT_PROVIDER = original; });

test("provider label follows AGENT_PROVIDER, with pr_quality falling back to Gemini", () => {
  process.env.AGENT_PROVIDER = "antigravity";
  for (const t of ["scrum", "tester", "pr_security", "pr_quality"]) assert.equal(agentProviderLabel(t), "Antigravity");

  process.env.AGENT_PROVIDER = "claude";
  assert.equal(agentProviderLabel("pr_security"), "Claude");
  assert.equal(agentProviderLabel("scrum"), "Claude");
  assert.equal(agentProviderLabel("pr_quality"), "Gemini");

  delete process.env.AGENT_PROVIDER; // default
  assert.equal(agentProviderLabel("pr_security"), "Claude");
});
