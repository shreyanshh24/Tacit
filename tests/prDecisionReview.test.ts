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

let title: string, ref: string, reply: Record<string, unknown>, conflicts: unknown, rawCheck: unknown, embedFails: boolean;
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
  generateJSON: async (prompt: string) => {
    const data = JSON.parse(prompt);
    sent.push(data);
    return data.decisions ? (rawCheck === undefined ? { conflicts } : rawCheck) : reply;
  },
  friendlyGeminiError: () => "", streamText: async () => {},
} });

beforeEach(() => {
  delete process.env.AGENT_PROVIDER;
  delete process.env.TACIT_PR_QUALITY_DECISIONS;
  title = "Handle flaky charges"; ref = "fix/charges"; embedFails = false; sent = []; posts = [];
  reply = { summary: "Adds retries.", suggestions: ["Name the limit."], verification: "Charge once." };
  conflicts = []; rawCheck = undefined;
  configure({});
});
function configure(extra: object) {
  db.prepare("UPDATE agents SET config=? WHERE id=1").run(JSON.stringify({ repo: "org/shop", prNumber: 9, ...extra }));
}
async function run() {
  const { runAgent } = await import("../lib/agents/runner");
  const row = db.prepare("SELECT status,log,result FROM agent_runs WHERE id=?").get(await runAgent(1)) as Record<string, string>;
  return { status: row.status, log: row.log, result: JSON.parse(row.result) };
}
const given = () => sent.find(s => s.decisions)?.decisions?.map(d => d.decisionId);

test("a PR without a ticket is checked against current decisions from its own project", async () => {
  conflicts = [{ decisionId: 50, explanation: "Retries in pay_client although PRIVATE-WORDING applies." }];
  const row = await run();
  assert.equal(row.status, "done", row.log);
  assert.deepEqual(given()?.sort(), [50, 53]);
  // The call that writes the public review sees the diff and nothing else.
  assert.deepEqual(sent.map(s => Object.keys(s)), [["diff"], ["diff", "decisions"]]);
  assert.match(posts[0], /may conflict with a saved project decision[^]*Resolve this first/);
  assert.doesNotMatch(posts[0], /Name the limit|Charge once/);
  assert.doesNotMatch(posts[0] + row.result.comment, /PRIVATE-WORDING|pay_client|Gateway owns|\b50\b/);
  const html = renderToStaticMarkup(createElement(ResultView, { res: row.result }));
  assert.match(html, /href="\/decisions\?decision=50"[^>]*>Gateway owns retries/);
  assert.match(html, /Retries in pay_client although PRIVATE-WORDING/);
  assert.match(html, /not posted[^]*Name the limit[^]*Charge once/);
});

test("a ticket in the title or branch still loads its decision first, without duplicates", async () => {
  ref = "feature/PAY-12";
  await run();
  assert.equal(given()?.[0], 50);
  assert.equal(new Set(given()).size, given()?.length);
});

test("a clean check is reported in Tacit and leaves the GitHub comment alone", async () => {
  const row = await run();
  assert.doesNotMatch(posts[0], /decision/i);
  assert.match(posts[0], /Name the limit[^]*Charge once/);
  assert.equal(row.result.heldSuggestions, undefined);
  assert.match(renderToStaticMarkup(createElement(ResultView, { res: row.result })), /No conflicts found with 2 related decisions/);
});

test("explanations reach GitHub only when the agent explicitly allows it", async () => {
  conflicts = [{ decisionId: 50, explanation: "Retries in pay_client." }];
  configure({ decisionDetails: "true" });
  await run();
  assert.doesNotMatch(posts[0], /Retries in/);
  configure({ decisionDetails: true });
  await run();
  assert.match(posts[1], /- Retries in pay\\_client\./);
});

test("model text is escaped for GitHub but stays readable in Tacit", async () => {
  reply = { summary: "Edits pay_client for @team <img>", suggestions: ["Rename [x](http://e.test)"], verification: "Run `it`" };
  const row = await run();
  assert.equal(row.result.summary, "Edits pay_client for @team <img>");
  assert.match(posts[0], /pay\\_client for ＠team &lt;img&gt;/);
  assert.doesNotMatch(posts[0], /@team|<img|(?<!\\)\[x|(?<!\\)`it/);
});

test("missing conflicts, unknown IDs and repeats never publish", async () => {
  for (const bad of [undefined, [{ decisionId: 54, explanation: "x" }], [{ decisionId: 51, explanation: "x" }],
    [{ decisionId: 50, explanation: "x" }, { decisionId: 50, explanation: "y" }], [{ decisionId: 50 }], [null]]) {
    conflicts = bad;
    assert.equal((await run()).status, "failed");
  }
  assert.deepEqual(posts, []);
});

test("a bare list from Gemini is read like a wrapped one", async () => {
  rawCheck = [];
  const clean = await run();
  assert.equal(clean.status, "done", clean.log);
  assert.deepEqual(clean.result.conflicts, []);
  rawCheck = [{ decisionId: 50, explanation: "Retries in the client." }];
  const found = await run();
  assert.equal(found.status, "done", found.log);
  assert.equal(found.result.conflicts[0].decisionId, 50);
  assert.match(posts[1], /may conflict with a saved project decision/);
});

test("a decision ID written as text still matches its decision", async () => {
  conflicts = [{ decisionId: "50", explanation: "Retries in the client." }];
  const row = await run();
  assert.equal(row.status, "done", row.log);
  assert.equal(row.result.conflicts[0].decisionId, 50);
});

test("an unusable check says what was wrong without quoting the reply", async () => {
  const secret = "PRIVATE-WORDING";
  const good = { decisionId: 50, explanation: secret };
  for (const [bad, reason] of [
    [{ [secret]: [] }, /no list of conflicts/], [null, /no list of conflicts/], [secret, /no list of conflicts/],
    [[good, good, good], /listed 3 conflicts for 2 decision\(s\)/],
    [[{ explanation: secret }], /conflict 1 of 1 had no decision ID/],
    [[{ decisionId: secret, explanation: secret }], /conflict 1 of 1 named a decision that was not sent/],
    [[{ decisionId: 54, explanation: secret }], /named a decision that was not sent/],
    [[good, { ...good, decisionId: "50" }], /conflict 2 of 2 repeated a decision/],
    [[{ decisionId: 50, explanation: secret.repeat(60) }], /missing or overlong explanation/],
  ] as [unknown, RegExp][]) {
    rawCheck = bad;
    const row = await run();
    assert.equal(row.status, "failed");
    assert.match(row.log, reason);
    assert.match(row.result.error, reason);
    assert.doesNotMatch(row.log + JSON.stringify(row.result), /PRIVATE-WORDING/);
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
  assert.deepEqual(sent.map(s => Object.keys(s)), [["diff"]]);
  assert.equal(row.result.decisionsChecked, undefined);
});
