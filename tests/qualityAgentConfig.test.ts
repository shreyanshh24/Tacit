import assert from "node:assert/strict";
import { mock, test } from "node:test";

const saved: string[] = [];
mock.module("../lib/session", { namedExports: { getSession: async () => ({ projectId: 1 }) } });
mock.module("../lib/projectRepository", { namedExports: { repositoryForProject: async () => "org/shop" } });
mock.module("../lib/agents/scheduler", { namedExports: { scheduleAgent: () => {}, initScheduler: async () => {} } });
mock.module("../lib/workspaceDb", { namedExports: {
  operationsDb: () => ({ create: async (...args: unknown[]) => { saved.push(String(args[3])); return { id: 1 }; } }),
  operationReads: () => ({}), databaseError: (e: unknown) => { throw e; },
} });

test("posting decision details is off unless the request sets exactly true", async () => {
  const { POST } = await import("../app/api/agents/route");
  for (const decisionDetails of [undefined, false, "true", 1, true]) {
    const response = await POST(new Request("http://localhost", { method: "POST",
      body: JSON.stringify({ type: "pr_quality", config: { repo: "org/shop", prNumber: 4, decisionDetails, extra: 1 } }) }));
    assert.equal(response.status, 200);
  }
  const plain = { repo: "org/shop", prNumber: 4, post: false };
  assert.deepEqual(saved.map(s => JSON.parse(s)), [plain, plain, plain, plain, { ...plain, decisionDetails: true }]);
});

test("an agent keeps a colour from the palette and nothing else", async () => {
  const { POST } = await import("../app/api/agents/route");
  saved.length = 0;
  for (const color of ["clay", "red; background:url(x)", "toString"])
    await POST(new Request("http://localhost", { method: "POST", body: JSON.stringify({ type: "tester", config: { branch: "v2", ticketKey: "A-1", color } }) }));
  const plain = { branch: "v2", ticketKey: "A-1", post: false };
  assert.deepEqual(saved.map(s => JSON.parse(s)), [{ ...plain, color: "clay" }, plain, plain]);
});

test("a new agent posts by itself only when the request sets exactly true", async () => {
  const { POST } = await import("../app/api/agents/route");
  saved.length = 0;
  for (const post of [undefined, "true", 1, true])
    await POST(new Request("http://localhost", { method: "POST", body: JSON.stringify({ type: "pr_security", config: { baseBranch: "main", post } }) }));
  assert.deepEqual(saved.map(s => JSON.parse(s).post), [false, false, false, true]);
});

test("a hosted site refuses agents that need local programs", async t => {
  process.env.TACIT_DB_MODE = "hosted";
  t.after(() => { delete process.env.TACIT_DB_MODE; });
  const { POST } = await import("../app/api/agents/route");
  saved.length = 0;
  for (const type of ["tester", "scrum", "pr_security"])
    assert.equal((await POST(new Request("http://localhost", { method: "POST", body: JSON.stringify({ type, config: {} }) }))).status, 400);
  assert.deepEqual(saved, []);
});
