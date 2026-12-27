import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

let calls = 0;
mock.module("../lib/llm", {namedExports:{
  FAST_MODEL: "fixture",
  generateJSON: async () => { calls++; await delay(100); return {mode:"assumptions"}; },
}});

test("clear project recall questions skip remote classification", async () => {
  const {classify} = await import("../lib/chatRouter");
  const questions = [
    "Why did we choose SQLite instead of PostgreSQL for Tacit?",
    "When are we currently planning to migrate Tacit’s database, what are we moving to, and why? If the plan changed, explain what it replaced and cite the records for both.",
    "What technical compromises did we make to keep our initial infrastructure simple and affordable?",
    "Who approved the change to our release plan?",
  ];
  calls = 0;
  const start = performance.now();
  const results = [];
  for (const question of questions) results.push(await classify(question));
  console.log("Recall routing (100 ms simulated provider):", calls, "calls in", (performance.now()-start).toFixed(2), "ms");
  assert.equal(calls,0);
  assert.deepEqual(results,questions.map(()=>"memory"));
});

test("other intents and mixed requests still use the classifier", async () => {
  const {classify} = await import("../lib/chatRouter");
  calls = 0;
  for (const message of ["What assumptions did we make?", "Why did we choose this? Identify the risks.",
    "Who approved this? Save a note about it.", "List all decisions", "What should we build next?"]) {
    assert.equal(await classify(message),"assumptions");
  }
  assert.equal(calls,5);
});
