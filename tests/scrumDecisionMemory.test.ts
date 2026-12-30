import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { after, beforeEach, mock, test } from "node:test";
import { openSqliteFixture } from "./sqliteFixture";
import { findScrumDecisionMemory } from "../lib/agents/scrumDecisionMemory";

const { db, close } = openSqliteFixture();
after(close);
db.exec("INSERT INTO members(id,team_id,name) VALUES(7,1,'Alex')");
mkdirSync("standups");

let prompts: string[];
let comments: string[];
let testingTicket = false;
let testEvents: unknown[] = [];
let exitCode = 0;
let verdict = "pass";
let reviewing = false;
let postedPRs: number[];
let modelResult: { updates: { ticketKey: string; comment: string }[]; decisions: unknown[] };

/* eslint-disable @typescript-eslint/no-require-imports */
const spawn = mock.method(require("node:child_process"), "spawn", (bin: string) => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new PassThrough() });
  let prompt = "";
  stdin.setEncoding("utf8").on("data", (chunk) => { prompt += chunk; });
  stdin.on("end", () => {
    prompts.push(prompt);
    if (testingTicket) for (const event of testEvents) stdout.write(JSON.stringify(event) + "\n");
    const result = reviewing ? { findings: [], comment: "Review complete." }
      : testingTicket ? { verdict, comment: "Test report." } : modelResult;
    stdout.write(JSON.stringify(bin === "fixture-agy"
      ? { event: "result", result: { status: "SUCCESS", response: JSON.stringify(result) } }
      : { type: "result", result: JSON.stringify(result) }));
    child.emit("close", exitCode);
  });
  return child;
});
after(() => spawn.mock.restore());

function replaceExports(modulePath: string, overrides: object) {
  require(modulePath);
  const cached = require.cache[modulePath]!;
  const original = cached.exports;
  cached.exports = { ...original, ...overrides };
  after(() => { cached.exports = original; });
}

replaceExports(require.resolve("../lib/github"), {
  validateRepository: async (repo: string) => {
    calls.push("validate " + repo);
    if (repo === denied) throw new Error("Denied");
  },
  listBranches: async (repo: string) => [repo],
  listOpenPRs: async (repo: string) => {
    calls.push("list " + repo);
    return [
      { number: 12, title: "PAY-40", headRefName: "fix/other", baseRefName: "main" },
      { number: 13, title: "pay-4: follow up PAY-4", headRefName: "fix/OPS-7-retry", baseRefName: "main" },
      { number: 14, title: "Update notes", headRefName: "docs", baseRefName: "PAY-4" },
    ];
  },
  getPRDiff: async (_id: number, repo: string) => { calls.push("diff " + repo); return "+ See DOC-9"; },
  prComment: async (id: number, _body: string, repo: string) => { calls.push("comment " + repo); postedPRs.push(id); },
  prepareWorkdir: async (_branch: string, repo: string) => { calls.push("clone " + repo); return process.cwd(); },
  headSha: async () => heads.length ? heads.shift() : "f".repeat(40),
  cleanupWorkdir() {},
});
const jiraConnections:unknown[]=[];
replaceExports(require.resolve("../lib/jira"), {
  fetchJiraIssues: async (_key:string,conn:unknown) => {jiraConnections.push(conn);return [{ source_id: "PAY-4", title: "Payment", content: "Acceptance: retry a failed payment. See PAY-40." }];},
  jiraComment: async (key: string,_body:string,conn:unknown) => { jiraConnections.push(conn);comments.push(key); },
});
let activeProject: number | null = 100;
replaceExports(require.resolve("../lib/session"), {
  getSession: async () => ({ projectId: activeProject, memberId: 7, teamId: 1 }),
});
const { runAgent } = require("../lib/agents/runner") as typeof import("../lib/agents/runner");
/* eslint-enable @typescript-eslint/no-require-imports */

let calls: string[];
let denied: string;
beforeEach(() => {
  delete process.env.AGENT_PROVIDER;
  process.env.AGY_BIN = "fixture-agy";
  process.env.TACIT_SOURCE_REPOSITORIES = JSON.stringify({100:"Acme/Atlas",101:"acme/beacon"});
  jiraConnections.length=0;
  calls = [];
  denied = "";
  activeProject = 100;
  prompts = [];
  comments = [];
  postedPRs = [];
  testEvents = [];
  exitCode = 0;
  verdict = "pass";
  reviewing = false;
  testingTicket = false;
  modelResult = { updates: [], decisions: [] };
  db.exec(`
    DELETE FROM test_outcomes;
    DELETE FROM scrum_proposals;
    DELETE FROM scrum_evidence;
    DELETE FROM agent_runs;
    DELETE FROM agents;
    DELETE FROM decisions;
    DELETE FROM documents;
    DELETE FROM projects;
    INSERT INTO projects (id, team_id, name) VALUES (100, 1, 'Standup project'), (101, 1, 'Sibling project');
    INSERT INTO agents (id, project_id, type, name, enabled) VALUES
      (1, 100, 'scrum', 'Daily Scrum', 0), (2, NULL, 'scrum', 'Legacy Daily Scrum', 0),
      (3, 100, 'tester', 'Tester', 0), (4, NULL, 'tester', 'Legacy Tester', 0),
      (5, 100, 'pr_security', 'Reviewer', 0), (6, NULL, 'pr_security', 'Legacy reviewer', 0);
  `);
});

async function runStandup(transcript: string, agentId = 1) {
  const previous = prompts.length;
  writeFileSync("standups/daily.txt", transcript);
  const id = await runAgent(agentId, "schedule", {
    folder: "standups", transcriptName: "daily.txt", project_id: 101,
  });
  const run = db.prepare("SELECT status, log FROM agent_runs WHERE id = ?").get(id) as { status: string; log: string };
  assert.equal(run.status, "done", run.log);
  assert.equal(prompts.length, previous + 1);
  return prompts[previous];
}

test("Daily Scrum receives exact eligible decisions from the agent's saved project", async () => {
  db.exec(`
    INSERT INTO documents (id,project_id,source,source_id,content,quarantined_at) VALUES
      (990,100,'jira','MEM-42','Removed source','2026-12-19'),
      (991,101,'jira','MEM-42','Foreign source',NULL);
    INSERT INTO decisions (id,project_id,title,decision,source_ids,source_document_id) VALUES
      (91,100,'Bounded retries','Use a maximum of three retries.','["MEM-42","OPS_2-7"]',NULL),
      (92,100,'Queue ownership','Keep queue ownership with operations.','["OPS_2-7"]',NULL),
      (93,101,'Foreign decision','Sibling project confidential detail.','["MEM-42"]',NULL),
      (94,100,'Near match','This belongs to a longer key.','["MEM-420"]',NULL),
      (95,100,'Quarantined decision','Quarantined historical detail.','["MEM-42"]',990),
      (96,100,'Flagged decision','Flagged historical detail.','["MEM-42","docs/legacy.md"]',NULL),
      (97,100,'Unavailable citation','Foreign citation historical detail.','["MEM-42"]',991),
      (98,100,'Malformed citation','Malformed historical detail.','[',NULL);
  `);

  const prompt = await runStandup("Today we tested mem-42 and reviewed OPS_2-7. MEM-42 is in progress.");
  assert.match(prompt, /Use a maximum of three retries\./);
  assert.match(prompt, /Keep queue ownership with operations\./);
  assert.equal(prompt.match(/Bounded retries/g)?.length, 1);
  assert.match(prompt, /"decisionId":91/);
  assert.doesNotMatch(prompt, /Foreign decision|Near match|Quarantined decision|Flagged decision|Unavailable citation|Malformed citation/);
  assert.equal(db.prepare("SELECT count(*) FROM decisions").pluck().get(), 8);
});

test("Daily Scrum caps saved memory across tickets and leaves unmatched runs without history", async () => {
  const insert = db.prepare(`
    INSERT INTO decisions (project_id,title,decision,source_ids,ts) VALUES (100,?,?,?,?)
  `);
  for (let day = 1; day <= 10; day++) {
    insert.run("Saved marker " + day, "x".repeat(510) + " beyond the excerpt", '["MEM-42","OPS-7"]',
      `2026-01-${String(day).padStart(2, "0")}`);
  }
  const prompt = await runStandup("Update on MEM-42 and OPS-7.");
  assert.equal(prompt.match(/Saved marker /g)?.length, 8);
  assert.doesNotMatch(prompt, /Saved marker [12]"|beyond the excerpt/);
  assert.match(prompt, /Saved marker 10/);

  activeProject = 100;
  prompts = [];
  const unmatched = await runStandup("Update on MEM-4.");
  assert.doesNotMatch(unmatched, /Saved marker|SAVED PROJECT DECISIONS/);

  activeProject = 100;
  prompts = [];
  await expectBlocked(2);
});

test("Daily Scrum only posts to keys mentioned in the transcript", async () => {
  db.exec(`
    INSERT INTO decisions (project_id,title,decision,source_ids) VALUES
      (100,'Prior decision','An older note mentions MEM-420 too.','["MEM-42"]');
  `);
  modelResult.updates = [
    { ticketKey: "MEM-420", comment: "Unexpected update based on history" },
    { ticketKey: "mem-42", comment: "Transcript update" },
  ];
  await runStandup("Today we reviewed MEM-42.");
  assert.deepEqual(comments, ["MEM-42"]);
});

const suggestion = { title: "Retry limit", decision: "Retry twice.", ticketKeys: ["PAY-4", "BAD-9"] };
async function propose() {
  modelResult.decisions = [suggestion, suggestion];
  await runStandup("PAY-4 agreed to retry twice.");
  assert.equal(db.prepare("SELECT 1 FROM decisions").get(), undefined);
  const api = await import("../app/api/decisions/proposals/route");
  const { proposals } = await (await api.GET()).json();
  assert.equal(proposals.length, 1);
  const [item] = proposals;
  const review = (action: string) => api.POST(new Request("http://localhost/api/decisions/proposals", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: item.id, action, reviewer: 99, decision: "tampered", projectId: 100 }),
  }));
  return { item, review, api };
}

test("Scrum proposals stay private until approved once, with original evidence and reviewer", async () => {
  const { item, review, api } = await propose();
  assert.equal(item.transcript, "PAY-4 agreed to retry twice.");
  assert.equal(item.filename, "daily.txt");
  assert.deepEqual(item.sources, ["PAY-4"]);
  assert.equal((await review("approve")).status, 200);
  assert.equal((await review("approve")).status, 409);
  assert.deepEqual((await (await api.GET()).json()).proposals, []);
  assert.deepEqual(db.prepare(`SELECT d.decision,d.source_ids,p.reviewed_by,p.status
    FROM decisions d JOIN scrum_proposals p ON p.decision_id=d.id
    JOIN agent_runs r ON r.id=p.run_id WHERE p.reviewed_at IS NOT NULL AND d.project_id=100`).all(),
    [{ decision: "Retry twice.", source_ids: '["PAY-4"]', reviewed_by: 7, status: "approved" }]);
  await runStandup("PAY-4 agreed to retry twice.");
  assert.ok(prompts[1].includes("Retry twice."));
  assert.deepEqual((await (await api.GET()).json()).proposals, []);
});

test("another project cannot see or approve and rejected suggestions stay out on rerun", async () => {
  const { review, api } = await propose();
  activeProject = 101;
  assert.deepEqual((await (await api.GET()).json()).proposals, []);
  assert.equal((await review("approve")).status, 404);
  activeProject = null;
  assert.equal((await review("approve")).status, 403);
  activeProject = 100;
  assert.equal((await review("maybe")).status, 400);
  assert.equal((await review("reject")).status, 200);
  assert.equal((await review("approve")).status, 409);
  await runStandup("PAY-4 agreed to retry twice.");
  assert.deepEqual((await (await api.GET()).json()).proposals, []);
  assert.equal(db.prepare("SELECT 1 FROM decisions").get(), undefined);
});

test("a failed audit write rolls back publication and leaves the proposal reviewable", async () => {
  const { review, api } = await propose();
  db.exec(`CREATE TEMP TRIGGER fail_review BEFORE UPDATE ON scrum_proposals
    BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END;`);
  try {
    await assert.rejects(review("approve"), /audit unavailable/);
    assert.equal(db.prepare("SELECT 1 FROM decisions").get(), undefined);
    assert.equal((await (await api.GET()).json()).proposals.length, 1);
  } finally {
    db.exec("DROP TRIGGER fail_review");
  }
  assert.equal((await review("approve")).status, 200);
});

async function runTester(ticketKey = "PAY-4", agentId = 3) {
  const previous = prompts.length;
  testingTicket = true;
  const id = await runAgent(agentId, "manual", { ticketKey, branch: "feature/payment", project_id: 101 });
  testingTicket = false;
  const run = db.prepare("SELECT status, log FROM agent_runs WHERE id=?").get(id) as { status: string; log: string };
  assert.equal(run.status, "done", run.log);
  assert.equal(prompts.length, previous + 1);
  return { id, prompt: prompts[previous], log: run.log };
}

test("Tester uses only the exact configured ticket and saved project, even with related keys in Jira", async () => {
  db.exec(`
    INSERT INTO documents (id,project_id,source,source_id,content,quarantined_at) VALUES
      (990,100,'jira','PAY-4','Removed source','2026-12-19');
    INSERT INTO decisions (id,project_id,title,decision,source_ids,source_document_id) VALUES
      (91,100,'Bounded retries','Check the retry limit.','["pay-4"]',NULL),
      (92,101,'Foreign history','Other team.','["PAY-4"]',NULL),
      (93,100,'Related history','Longer key.','["PAY-40"]',NULL),
      (94,100,'Removed history','Quarantined.','["PAY-4"]',990),
      (95,100,'Flagged history','Flagged.','["PAY-4","docs/legacy.md"]',NULL);
  `);
  const { prompt, log } = await runTester(" pay-4 ");
  assert.match(prompt, /"decisionId":91/);
  assert.match(prompt, /Check the retry limit/);
  assert.match(prompt, /Acceptance: retry a failed payment/);
  assert.doesNotMatch(prompt, /Foreign history|Related history|Removed history|Flagged history/);
  assert.match(log, /Loaded 1 saved project decision/);
  assert.doesNotMatch(log, /Check the retry limit/);
  assert.deepEqual(comments, ["PAY-4"]);
  for (const result of [await runTester("PAY-404")]) {
    assert.doesNotMatch(result.prompt, /SAVED PROJECT DECISIONS|Bounded retries|Foreign history/);
  }
});

async function rejectPendingProposal() {
  const api = await import("../app/api/decisions/proposals/route");
  const { proposals } = await (await api.GET()).json();
  assert.equal((await api.POST(new Request("http://localhost/api/decisions/proposals", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: proposals[0].id, action: "reject" }),
  }))).status, 200);
}

test("Tester receives a Scrum decision only after approval and excludes rejected suggestions", async () => {
  const { review } = await propose();
  assert.doesNotMatch((await runTester()).prompt, /Retry twice/);
  assert.equal((await review("approve")).status, 200);
  modelResult.decisions = [{ ...suggestion, title: "Discard", decision: "Skip payment checks." }];
  await runStandup("PAY-4 discussed checks.");
  await rejectPendingProposal();
  const { prompt } = await runTester();
  assert.match(prompt, /Retry twice/);
  assert.doesNotMatch(prompt, /Skip payment checks/);
  assert.equal(db.prepare("SELECT count(*) FROM decisions").pluck().get(), 1);
});

test("Tester caps decision count and excerpt length", async () => {
  for (let i = 1; i <= 10; i++) {
    db.prepare("INSERT INTO decisions(project_id,title,decision,source_ids,ts) VALUES(100,?,?,'[\"PAY-4\"]','2026-01-01')")
      .run("Context " + i, "x".repeat(510) + " hidden tail");
  }
  const { prompt } = await runTester();
  assert.equal(prompt.match(/"decisionId":/g)?.length, 8);
  assert.doesNotMatch(prompt, /Context [12]"|hidden tail/);
});

async function reviewPR(prNumber?: number, agentId = 5) {
  const previous = prompts.length;
  reviewing = true;
  try {
    const id = await runAgent(agentId, "manual", { prNumber, project_id: 101, title: "DOC-9" });
    const run = db.prepare("SELECT status, log FROM agent_runs WHERE id=?").get(id) as { status: string; log: string };
    assert.equal(run.status, "done", run.log);
    assert.equal(prompts.length, previous + 1);
    return { id, prompt: prompts[previous], log: run.log };
  } finally {
    reviewing = false;
  }
}

test("Scrum, Tester and PR Security prompts receive the replacement once and omit old guidance",async()=>{
  db.exec(`INSERT INTO decisions(id,project_id,title,decision,source_ids) VALUES
    (91,100,'Retry cap','Retired guidance','["PAY-4"]'),
    (92,100,'New cap','Current guidance','["PAY-4","OPS-7"]');
    INSERT INTO decision_versions(project_id,previous_id,decision_id,version,changed_by,reason)
    VALUES(100,91,92,2,7,'Updated policy')`);
  for (const prompt of [await runStandup("PAY-4 update"), (await runTester()).prompt, (await reviewPR(13)).prompt]) {
    assert.doesNotMatch(prompt,/Retired guidance/);
    assert.equal(prompt.split("Current guidance").length,2);
  }
});

test("linked memory is bounded, version-aware and secondary in all three agent prompts",async()=>{
  db.exec(`INSERT INTO documents(project_id,source,source_id,content) VALUES
    (100,'jira','PAY-4','a'),(100,'jira','PAY-5','b');
    INSERT INTO jira_ticket_links(project_id,ticket,related) VALUES(100,'PAY-4','PAY-5');
    INSERT INTO decisions(id,project_id,decision,source_ids) VALUES
    (101,100,'Direct rule','["PAY-4","PAY-5"]'),
    (102,100,'Retired policy','["PAY-5"]'), (103,100,'Older related','["PAY-5"]'),
    (104,100,'Second related','["PAY-5"]'),(105,100,'Current policy','[]'),
    (106,100,'Unsafe related','["PAY-5","docs/legacy.md"]');
    INSERT INTO decision_versions(project_id,previous_id,decision_id,version,changed_by,reason)
    VALUES(100,102,105,2,7,'Changed')`);
  for (const prompt of [await runStandup("PAY-4 today"), (await runTester()).prompt, (await reviewPR(13)).prompt]) {
    assert.match(prompt,/Current policy/);
    assert.match(prompt,/Second related/);
    assert.match(prompt,/"relatedVia":\{"from":"PAY-4","to":"PAY-5"\}/);
    assert.doesNotMatch(prompt,/Older related|Unsafe related|Retired policy/);
    assert.equal(prompt.split("Direct rule").length,2);
    assert.ok(prompt.indexOf("Direct rule") < prompt.indexOf("Current policy"));
  }
  db.exec(`UPDATE decisions SET decision=replace(hex(zeroblob(500)),'0','界') WHERE id IN (103,104,105)`);
  const long=(await runTester()).prompt;
  const preview=findScrumDecisionMemory(db,100,["PAY-4"]);
  assert.equal(preview.length,2);
  for (const match of preview) assert.ok(long.includes('"decisionId":'+match.entry.id));
  db.exec("DELETE FROM jira_ticket_links");
  const direct=(await runTester()).prompt;
  const extra=Buffer.byteLength(long)-Buffer.byteLength(direct);
  assert.ok(extra>0 && extra<=2048);
});

test("connected retrieval bounds fan-out, preserves the total cap and excludes archived endpoints",()=>{
  const doc=db.prepare("INSERT INTO documents(project_id,source,source_id,content) VALUES(100,'jira',?,'text')");
  const edge=db.prepare("INSERT INTO jira_ticket_links(project_id,ticket,related) VALUES(100,'PAY-1',?)");
  const decide=db.prepare("INSERT INTO decisions(project_id,decision,source_ids) VALUES(100,?,?)");
  doc.run("PAY-1");
  for(let i=2;i<=7;i++){
    doc.run("PAY-"+i);
    edge.run("PAY-"+i);
    decide.run("Related "+i,JSON.stringify(["PAY-"+i]));
  }
  const read=()=>findScrumDecisionMemory(db,100,["PAY-1"]);
  assert.deepEqual(read().map(m=>m.entry.decision),["Related 6","Related 5"]);
  db.exec("UPDATE documents SET source_deleted_at='now' WHERE source_id='PAY-1'");
  assert.deepEqual(read(),[]);
  db.exec("UPDATE documents SET source_deleted_at=NULL WHERE source_id='PAY-1'");
  for(let i=0;i<7;i++) decide.run("Direct "+i,'["PAY-1"]');
  assert.equal(read().length,8);
  assert.equal(read().filter(m=>m.relatedVia).length,1);
  decide.run("Last",'["PAY-1"]');
  assert.equal(read().filter(m=>m.relatedVia).length,0);
});

test("PR memory uses only the selected title and head branch in the saved project", async () => {
  db.exec(`
    INSERT INTO decisions (id,project_id,title,decision,source_ids) VALUES
      (91,100,'Retry cap','Two retries.','["PAY-4"]'),
      (92,100,'Operations','Queue policy.','["OPS-7"]'),
      (93,100,'Shared rule','One record.','["PAY-4","OPS-7"]'),
      (94,100,'Longer ticket','Another PR.','["PAY-40"]'),
      (95,101,'Sibling record','Private.','["PAY-4"]'),
      (96,100,'Diff only','Ignore.','["DOC-9"]'),
      (97,100,'Flagged history','Unverified.','["PAY-4","docs/legacy.md"]');
  `);
  const { prompt, log } = await reviewPR();
  assert.match(prompt, /"decisionId":91/);
  assert.match(prompt, /Queue policy/);
  assert.equal(prompt.match(/Shared rule/g)?.length, 1);
  assert.doesNotMatch(prompt, /Longer ticket|Sibling record|Diff only|Flagged history/);
  assert.match(log, /Loaded 3 saved project decision/);
  assert.doesNotMatch(log, /Two retries|Queue policy/);
  const explicit = await reviewPR(12);
  assert.match(explicit.prompt, /Longer ticket/);
  assert.doesNotMatch(explicit.prompt, /Retry cap|Operations|Shared rule/);
  for (const run of [await reviewPR(14)]) {
    assert.doesNotMatch(run.prompt, /SAVED PROJECT DECISIONS|Retry cap|Sibling record|Diff only/);
  }
  assert.deepEqual(postedPRs, [13, 12, 14]);
});

test("PR review sees Scrum decisions after approval and excludes rejected proposals", async () => {
  const { review } = await propose();
  assert.doesNotMatch((await reviewPR(13)).prompt, /Retry twice/);
  assert.equal((await review("approve")).status, 200);
  modelResult.decisions = [{ ...suggestion, title: "Discard", decision: "Rejected context." }];
  await runStandup("PAY-4 discussed a different limit.");
  await rejectPendingProposal();
  const { prompt } = await reviewPR(13);
  assert.match(prompt, /Retry twice/);
  assert.doesNotMatch(prompt, /Rejected context/);
});

test("PR memory shares one excerpt budget across title and branch", async () => {
  for (let i = 0; i < 10; i++) {
    db.prepare("INSERT INTO decisions(project_id,title,decision,source_ids) VALUES(100,?,?,?)")
      .run("Choice " + i, "x".repeat(510) + " hidden tail", JSON.stringify([i % 2 ? "PAY-4" : "OPS-7"]));
  }
  const { prompt } = await reviewPR(13);
  assert.equal(prompt.match(/"decisionId":/g)?.length, 8);
  assert.doesNotMatch(prompt, /Choice [01]"|hidden tail/);
});

function jestEvents(pass = true, command = "npx jest --json --runInBand") {
  const report = { success: pass, numTotalTests: 1, numFailedTests: pass ? 0 : 1,
    numPassedTests: pass ? 1 : 0, numRuntimeErrorTestSuites: 0,
    testResults: [{ assertionResults: [{ fullName: "Payment retry boundary", status: pass ? "passed" : "failed",
      failureMessages: ["private raw stack"] }] }] };
  return [
    { type: "assistant", message: { content: [{ type: "tool_use", id: "tool1", name: "Bash", input: { command } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tool1", is_error: !pass,
      content: (pass ? "" : "Exit code 1\n") + JSON.stringify(report) }] } },
  ];
}

async function outcomeQueue() {
  const api = await import("../app/api/test-outcomes/route");
  return (await (await api.GET()).json()).outcomes;
}

async function reviewOutcome(id: number, action: string) {
  const api = await import("../app/api/test-outcomes/route");
  return api.POST(new Request("http://localhost/api/test-outcomes", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, action, projectId: 100, reviewed_by: 999, verdict: "tampered" }),
  }));
}

test("a completed Jest run enters exact-ticket agent memory only after a project member approves", async () => {
  testEvents = jestEvents();
  const run = await runTester();
  assert.match(run.log, /awaiting approval/i);
  assert.equal(db.prepare("SELECT json_extract(result, '$.testOutcomeProposed') FROM agent_runs WHERE id=?").pluck().get(run.id), 1);
  testEvents = [];
  const pending = await outcomeQueue();
  assert.equal(pending.length, 1);
  const [item] = pending;
  assert.equal(item.run_id, run.id);
  assert.equal(item.ticket, "PAY-4");
  assert.equal(item.branch, "feature/payment");
  assert.equal(item.repo, "acme/atlas");
  assert.deepEqual(item.tests, [{ name: "Payment retry boundary", status: "passed" }]);
  assert.doesNotMatch(JSON.stringify(item), /private raw stack/);
  assert.doesNotMatch((await runTester()).prompt, /Payment retry boundary/);
  activeProject = 101;
  assert.deepEqual(await outcomeQueue(), []);
  assert.equal((await reviewOutcome(item.id, "approve")).status, 404);
  activeProject = null;
  assert.equal((await reviewOutcome(item.id, "approve")).status, 403);
  activeProject = 100;
  assert.equal((await reviewOutcome(item.id, "edit")).status, 400);
  assert.equal((await reviewOutcome(item.id, "approve")).status, 200);
  assert.equal((await reviewOutcome(item.id, "reject")).status, 409);
  const [saved] = await outcomeQueue();
  assert.equal(saved.status, "approved");
  assert.equal(saved.reviewed_by, 7);
  assert.ok(saved.reviewed_at);
  assert.equal(saved.verdict, "pass");
  for (const prompt of [(await runTester()).prompt, await runStandup("PAY-4 today"), (await reviewPR(13)).prompt]) {
    assert.match(prompt, /Payment retry boundary/);
    assert.doesNotMatch(prompt, /private raw stack/);
  }
  assert.doesNotMatch((await runTester("PAY-40")).prompt, /Payment retry boundary/);
  await expectBlocked(4);
  assert.equal(db.prepare("SELECT 1 FROM decisions").get(), undefined);
});

test("failed assertions can be reviewed and rejected without publishing them", async () => {
  verdict = "fail";
  testEvents = jestEvents(false);
  await runTester();
  testEvents = [];
  const [item] = await outcomeQueue();
  assert.equal(item.verdict, "fail");
  assert.equal((await reviewOutcome(item.id, "reject")).status, 200);
  assert.equal((await reviewOutcome(item.id, "approve")).status, 409);
  assert.deepEqual(await outcomeQueue(), []);
  assert.doesNotMatch((await runTester()).prompt, /Payment retry boundary/);
});

test("no publication candidates from markers, unmatched output, contradictions or incomplete runs", async () => {
  for (const events of [
    [{ type: "assistant", message: { content: [{ type: "text", text: 'TEST_PLAN: ["Fallback"]\nTEST_RESULT: {"name":"Fallback","status":"pass"}' }] } }],
    jestEvents().slice(1), jestEvents(false), jestEvents(true, "cat old-report.json"),
    jestEvents().slice(0, 1), [...jestEvents(), ...jestEvents().slice(0, 1)],
  ]) {
    testEvents = events;
    await runTester();
  }
  testEvents = jestEvents();
  await expectBlocked(4);
  verdict = "inconclusive";
  await runTester();
  assert.deepEqual(await outcomeQueue(), []);
});

test("malformed counts and missing tool pairs cannot propose outcomes", async () => {
  const incorrect = JSON.parse(JSON.stringify(jestEvents()));
  incorrect[1].message.content[0].content = incorrect[1].message.content[0].content.replace('"numTotalTests":1', '"numTotalTests":9');
  const mismatched = JSON.parse(JSON.stringify(jestEvents()));
  mismatched[1].message.content[0].tool_use_id = "different";
  for (const events of [incorrect, mismatched]) {
    testEvents = events;
    await runTester();
  }
  assert.deepEqual(await outcomeQueue(), []);
});

async function expectBlocked(agent: number) {
  const before = prompts.length;
  const id = await runAgent(agent, "manual", { branch: "main", ticketKey: "PAY-4", folder: "standups",
    transcriptName: "daily.txt", project_id: 100, repo: "acme/atlas" });
  assert.equal(db.prepare("SELECT status FROM agent_runs WHERE id=?").pluck().get(id), "failed");
  assert.equal(prompts.length, before);
}

test("unknown provider stops before starting a CLI", async () => {
  process.env.AGENT_PROVIDER = "typo";
  await expectBlocked(3);
});

test("Scrum and Tester switch together and only paired Antigravity Jest events propose memory", async () => {
  process.env.AGENT_PROVIDER = "antigravity";
  assert.match(await runStandup("PAY-4 progress"), /PAY-4 progress/);
  const { prompt } = await runTester();
  assert.match(prompt, /PAY-4/);
  assert.equal(db.prepare("SELECT count(*) FROM test_outcomes").pluck().get(), 0);
  const block = jestEvents()[1].message.content[0];
  assert.ok("content" in block);
  const output = block.content;
  const step = { step_index: 2, step_type: "tool", tool_name: "run_command",
    tool_info: { name: "run_command", parameters: { CommandLine: "npx jest --json" } } };
  testEvents = [
    { event: "step_update", step_update: { ...step, state: "ACTIVE" } },
    { event: "step_update", step_update: { ...step, state: "DONE",
      tool_info: { ...step.tool_info, output: "Command exited with code 0.\n\nCommand output:\n" + output } } },
  ];
  await runTester();
  assert.equal(db.prepare("SELECT count(*) FROM test_outcomes").pluck().get(), 1);
  for (const call of spawn.mock.calls.slice(-3)) assert.equal(call.arguments[0], "fixture-agy");
  assert.equal(JSON.parse(prompt).event, "user");
  assert.match(JSON.parse(prompt).message.content, /PAY-4/);
  const mismatched = JSON.parse(JSON.stringify(testEvents));
  mismatched[1].step_update.step_index++;
  testEvents = mismatched;
  await runTester();
  assert.equal(db.prepare("SELECT count(*) FROM test_outcomes").pluck().get(), 1);
});

test("nonzero exit overrides a successful Antigravity response", async () => {
  process.env.AGENT_PROVIDER = "antigravity";
  exitCode = 1;
  testingTicket = true;
  const id = await runAgent(3, "manual", { branch: "main", ticketKey: "PAY-4" });
  assert.equal(db.prepare("SELECT status FROM agent_runs WHERE id=?").pluck().get(id), "failed");
  assert.deepEqual(comments, []);
});

for (const provider of ["claude", "antigravity"]) test(provider + " errors cannot be overwritten by later success or cause a retry", async () => {
  process.env.AGENT_PROVIDER = provider;
  testingTicket = true;
  testEvents = provider === "claude" ? [...jestEvents(), { type: "result", is_error: true }]
    : [{ event: "result", result: { status: "ERROR" } }];
  const id = await runAgent(3, "manual", { branch: "main", ticketKey: "PAY-4" });
  assert.equal(db.prepare("SELECT status FROM agent_runs WHERE id=?").pluck().get(id), "failed");
  assert.equal(prompts.length, 1);
  assert.deepEqual(await outcomeQueue(), []);
  assert.deepEqual(comments, []);
});

test("Scrum, Tester and PR operations use only the agent project repo including outcome provenance", async () => {
  db.exec(`UPDATE agents SET config='{"repo":"other/override"}';
    UPDATE agents SET project_id=101 WHERE id=3`);
  await runStandup("PAY-4 progress");
  testEvents = jestEvents();
  await runTester();
  await reviewPR(13);
  assert.deepEqual(calls, ["validate acme/atlas","clone acme/atlas","validate acme/beacon","clone acme/beacon",
    "validate acme/atlas","list acme/atlas","diff acme/atlas","clone acme/atlas","comment acme/atlas"]);
  assert.equal(db.prepare("SELECT repo FROM test_outcomes").pluck().get(), "acme/beacon");
  assert.equal(db.prepare("SELECT commit_sha FROM test_outcomes").pluck().get(), "f".repeat(40));
});

test("unscoped, disconnected and denied agents stop before external work", async () => {
  writeFileSync("standups/daily.txt", "PAY-4 today");
  for (const id of [2,4,6]) await expectBlocked(id);
  delete process.env.TACIT_SOURCE_REPOSITORIES;
  for (const id of [1,3,5]) await expectBlocked(id);
  assert.deepEqual(calls, []);
  process.env.TACIT_SOURCE_REPOSITORIES = '{"100":"acme/atlas"}';
  denied = "acme/atlas";
  for (const id of [1,3,5]) await expectBlocked(id);
  assert.deepEqual(calls, Array(3).fill("validate acme/atlas"));
  assert.deepEqual(comments, []);
});

test("branch and PR pickers and access check use the active session and fail closed", async () => {
  const branches = await import("../app/api/github/branches/route");
  const prs = await import("../app/api/github/prs/route");
  assert.deepEqual((await (await branches.GET()).json()).branches, ["acme/atlas"]);
  activeProject = 101;
  await prs.GET();
  assert.ok(calls.includes("list acme/beacon"));
  const check = await import("../app/api/github/repository/route");
  assert.equal((await (await check.GET()).json()).repo, "acme/beacon");
  denied = "acme/beacon";
  assert.equal((await check.GET()).status, 403);
  activeProject = null;
  assert.equal((await branches.GET()).status, 403);
  assert.equal((await prs.GET()).status, 403);
});

test("watcher scopes listings, ignores denied repos and separates identical PR numbers across bindings", async () => {
  const { pollProjectPRs } = await import("../lib/agents/watcher");
  db.exec("UPDATE agents SET enabled=1 WHERE id IN (5,6); UPDATE agents SET project_id=101 WHERE id=6");
  const starts: number[] = [];
  const start = (id: number) => {
    starts.push(id);
    return Number(db.prepare("INSERT INTO agent_runs(agent_id,status) VALUES(?,'running')").run(id).lastInsertRowid);
  };
  denied = "acme/atlas";
  await pollProjectPRs(start);
  assert.deepEqual(starts, [6]);
  assert.ok(!calls.includes("list acme/atlas"));
  denied = "";
  await pollProjectPRs(start);
  assert.deepEqual(starts, [6,5]);
  db.exec("UPDATE agent_runs SET status='done',github_repo='acme/atlas',pr_ref='12' WHERE agent_id=5");
  process.env.TACIT_SOURCE_REPOSITORIES = '{"100":"acme/changed","101":"acme/beacon"}';
  await pollProjectPRs(start);
  assert.deepEqual(starts, [6,5,5]);
  assert.ok(calls.includes("list acme/changed"));
});

test("an explicit PR absent from the assigned repository cannot trigger a clone or comment", async () => {
  const id = await runAgent(5, "manual", { prNumber: 99, repo: "acme/beacon" });
  const row = db.prepare("SELECT status,github_repo FROM agent_runs WHERE id=?").get(id);
  assert.deepEqual(row, { status: "failed", github_repo: "acme/atlas" });
  assert.deepEqual(calls, ["validate acme/atlas", "list acme/atlas"]);
  assert.deepEqual(prompts, []);
  assert.deepEqual(postedPRs, []);
});

const heads: (string | null)[] = [];
test("a changed checkout cannot produce an approval candidate", async () => {
  heads.push("a".repeat(40), "b".repeat(40));
  testEvents = jestEvents();
  try {
    const run = await runTester();
    assert.equal(db.prepare("SELECT count(*) FROM test_outcomes WHERE run_id=?").pluck().get(run.id), 0);
    assert.match(run.log, /commit/i);
  } finally { heads.length = 0; testEvents = []; }
});

test("scheduled Scrum reads and comments with its project Jira connection",async()=>{
  db.exec("UPDATE projects SET jira_base_url='https://project.invalid',jira_email='test',jira_token='local' WHERE id=100");
  modelResult.updates=[{ticketKey:"PAY-4",comment:"Ready"}];
  await runStandup("PAY-4 is ready");
  const expected={baseUrl:"https://project.invalid",email:"test",token:"local"};
  assert.deepEqual(jiraConnections,[expected,expected]);
});

test("PR Security runs on the configured provider in read-only review mode", async () => {
  process.env.AGENT_PROVIDER = "antigravity";
  const before = spawn.mock.calls.length;
  await reviewPR(13);
  const bins = spawn.mock.calls.slice(before).map((c: { arguments: unknown[] }) => c.arguments[0]);
  assert.ok(bins.includes("fixture-agy"), "PR Security should spawn the configured Antigravity binary");
  assert.ok(!bins.includes("claude"), "PR Security must not fall back to Claude when Antigravity is configured");

  const agy = spawn.mock.calls.slice(before).find((c: { arguments: unknown[] }) => c.arguments[0] === "fixture-agy")!;
  const args = agy.arguments[1] as string[];
  assert.ok(args.includes("--sandbox"), "a security review must run sandboxed (read-only)");
  assert.ok(args.includes("plan") && !args.includes("auto"), "review must use plan mode, not auto");
});
