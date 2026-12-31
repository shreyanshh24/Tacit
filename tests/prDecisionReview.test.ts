import assert from "node:assert/strict";
import { after, beforeEach, mock, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ResultView } from "../components/agentUi";
import { openSqliteFixture } from "./sqliteFixture";

const { db, close } = openSqliteFixture();
after(close);
process.env.TACIT_SOURCE_REPOSITORIES = '{"1":"org/shop"}';
db.exec(`INSERT INTO projects(id,team_id,name) VALUES(1,1,'Shop'),(2,1,'Other');
  INSERT INTO agents(id,project_id,type,name,config) VALUES(1,1,'pr_quality','Review','{"repo":"org/shop","prNumber":9}');
  INSERT INTO members(id,team_id,name) VALUES(7,1,'Alex');
  INSERT INTO decisions(id,project_id,title,decision,source_ids) VALUES
    (50,1,'Gateway owns retries','PRIVATE-WORDING retry at the gateway only','["PAY-12"]'),
    (51,1,'Paise only','money is stored in paise','[]'),
    (52,1,'Old retry rule','retry three times','[]'),
    (53,1,'Newer retry rule','retry once at most','[]'),
    (54,2,'Foreign rule','retry in another project','[]');
  INSERT INTO decision_versions(project_id,previous_id,decision_id,version,changed_by,reason) VALUES(1,52,53,2,7,'charges');`);

let title: string, ref: string, reply: Record<string, unknown>, embedFails: boolean;
let sent: { diff: string; decisions?: { decisionId: number }[] }[], posts: string[];
// Retries, paise and everything else are unrelated directions.
mock.module("../lib/embeddings", { namedExports: { embed: async (text: string) => {
  if (embedFails) throw new Error("model missing");
  return /retr(y|ies)/i.test(text) ? [1, 0, 0] : /paise/i.test(text) ? [0, 1, 0] : [0, 0, 1];
} } });
mock.module("../lib/github", { namedExports: {
  validateRepository: async () => {},
  qualityPR: async () => ({ number: 9, state: "open", title, head: { sha: "a".repeat(40), ref }, base: { sha: "b".repeat(40) } }),
  getPRDiff: async () => "diff --git a/src/pay.ts b/src/pay.ts\n+retry(charge)\n+// PAY-99",
  prComment: async (_: number, body: string) => { posts.push(body); },
  listOpenPRs: async () => [], listBranches: async () => [], listRepoFiles: async () => [], getFileContent: async () => null,
  prepareQualityWorkdir: async () => assert.fail(), prepareWorkdir: async () => assert.fail(), cleanupWorkdir: () => {},
} });
mock.module("../lib/gemini", { namedExports: {
  generateJSON: async (prompt: string) => { sent.push(JSON.parse(prompt)); return reply; },
  friendlyGeminiError: () => "", streamText: async () => {},
} });

beforeEach(() => {
  delete process.env.AGENT_PROVIDER;
  delete process.env.TACIT_PR_QUALITY_DECISIONS;
  title = "Handle flaky charges"; ref = "fix/charges"; embedFails = false; sent = []; posts = [];
  reply = { summary: "Adds retries.", suggestions: [], verification: "Charge once.", conflicts: [] };
});
async function run() {
  const { runAgent } = await import("../lib/agents/runner");
  const row = db.prepare("SELECT status,log,result FROM agent_runs WHERE id=?").get(await runAgent(1)) as Record<string, string>;
  return { status: row.status, log: row.log, result: JSON.parse(row.result) };
}
const given = () => sent[0].decisions?.map(d => d.decisionId);

test("a PR without a ticket is checked against current decisions from its own project", async () => {
  reply.conflicts = [{ decisionId: 50, explanation: "Retries in the client although the gateway owns them." }];
  const row = await run();
  assert.equal(row.status, "done", row.log);
  assert.deepEqual(given()?.sort(), [50, 53]);
  assert.match(posts[0], /Conflicts with project decisions\*\*\n- Retries in the client/);
  assert.doesNotMatch(posts[0], /PRIVATE-WORDING|decision=|\b50\b/);
  const html = renderToStaticMarkup(createElement(ResultView, { res: row.result }));
  assert.match(html, /href="\/decisions\?decision=50"[^>]*>Gateway owns retries/);
});

test("a ticket in the title or branch still loads its decision first, without duplicates", async () => {
  ref = "feature/PAY-12";
  await run();
  assert.equal(given()?.[0], 50);
  assert.equal(new Set(given()).size, given()?.length);
});

test("a clean check is reported in Tacit and leaves the GitHub comment alone", async () => {
  const row = await run();
  assert.doesNotMatch(posts[0], /Conflicts/);
  assert.match(renderToStaticMarkup(createElement(ResultView, { res: row.result })), /No conflicts found with 2 related decisions/);
});

test("missing conflicts, unknown IDs and repeats never publish", async () => {
  for (const conflicts of [undefined, [{ decisionId: 54, explanation: "x" }], [{ decisionId: 51, explanation: "x" }],
    [{ decisionId: 50, explanation: "x" }, { decisionId: 50, explanation: "y" }], [{ decisionId: 50 }], [null]]) {
    reply.conflicts = conflicts;
    assert.equal((await run()).status, "failed");
  }
  assert.deepEqual(posts, []);
});

test("an unavailable embedding model falls back to ticket links and says so", async () => {
  embedFails = true; ref = "feature/PAY-12";
  const row = await run();
  assert.equal(row.status, "done", row.log);
  assert.deepEqual(given(), [50]);
  assert.match(row.log, /Only decisions linked by ticket were checked/);
});

test("the off switch sends only the diff", async () => {
  process.env.TACIT_PR_QUALITY_DECISIONS = "off"; ref = "feature/PAY-12";
  const row = await run();
  assert.deepEqual(Object.keys(sent[0]), ["diff"]);
  assert.equal(row.result.decisionsChecked, undefined);
});
