import assert from "node:assert/strict";
import { test } from "node:test";
import { prSecurityPrompt } from "../lib/agents/prompts";

const base = { prNumber: 7, branch: "feature/x", diff: "const secret = 'abc'", savedDecisions: [] };

test("Antigravity (inline-only) security prompt forbids tools and reviews the diff only", () => {
  const p = prSecurityPrompt({ ...base, inlineOnly: true });
  assert.match(p, /Do not use tools/);
  assert.match(p, /based ONLY on the unified diff/i);
  assert.doesNotMatch(p, /clone of the PR's head branch/);
  assert.doesNotMatch(p, /Read the changed files for context/);
  assert.match(p, /"findings"/); // still asks for the JSON contract
});

test("Claude (agentic) security prompt keeps file-reading context", () => {
  const p = prSecurityPrompt({ ...base, inlineOnly: false });
  assert.match(p, /clone of the PR's head branch/);
  assert.match(p, /Read the changed files for context/);
  assert.doesNotMatch(p, /Do not use tools/);
});
