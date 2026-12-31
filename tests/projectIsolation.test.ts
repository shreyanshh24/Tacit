import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { after, beforeEach, mock, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { openSqliteFixture } from "./sqliteFixture";
import { decodeEmbedding } from "../lib/embeddings";

const owner = { teamId: 1, memberId: 10, projectId: 100 };
const jiraToken = "fixture-only-jira-token";
let cookie: string | undefined;
process.env.TACIT_DEMO_MODE = "true";
delete process.env.GOOGLE_CLIENT_ID;
mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({
      get: () => cookie === undefined ? undefined : { value: cookie },
      set: (_name: string, value: string) => { cookie = value; },
    }),
  },
});
const fixture = openSqliteFixture();
after(fixture.close);
writeFileSync("data/seed.json", JSON.stringify({ documents: [] }));
const { db } = fixture;
// Load route modules after the fixture sets the database location and installs mocks.
/* eslint-disable @typescript-eslint/no-require-imports */
const embeddingsPath = require.resolve("../lib/embeddings");
require(embeddingsPath);
const embeddingsModule = require.cache[embeddingsPath]!;
const originalEmbeddings = embeddingsModule.exports;
embeddingsModule.exports = { ...originalEmbeddings, embed: async () => [1, 0] };
after(() => { embeddingsModule.exports = originalEmbeddings; });
const projects: typeof import("../app/api/projects/route") = require("../app/api/projects/route");
const sample: typeof import("../app/api/projects/sample/route") = require("../app/api/projects/sample/route");
const session: typeof import("../app/api/session/route") = require("../app/api/session/route");
const conversations: typeof import("../app/api/conversations/route") = require("../app/api/conversations/route");
const conversation: typeof import("../app/api/conversations/[id]/route") = require("../app/api/conversations/[id]/route");
const project: typeof import("../app/api/projects/[id]/route") = require("../app/api/projects/[id]/route");
const jira: typeof import("../app/api/ingest-jira/route") = require("../app/api/ingest-jira/route");
let agentActions: string[];
const stub = (modulePath: string, overrides: object) => {
  const cachedModule = require.cache[modulePath]!;
  const original = cachedModule.exports;
  cachedModule.exports = { ...original, ...overrides };
  after(() => { cachedModule.exports = original; });
};
require("../lib/agents/runner");
stub(require.resolve("../lib/agents/runner"), {
  startAgentRun: () => { agentActions.push("run"); return 42; },
});
require("../lib/agents/scrumWatch");
stub(require.resolve("../lib/agents/scrumWatch"), {
  scanScrumFolder: () => { agentActions.push("scan"); return { queued: 0, files: [] }; },
});
let branchLookups: number;
require("../lib/repoDocs");
stub(require.resolve("../lib/repoDocs"), {
  getBranchDocChunks: async () => {
    branchLookups++;
    return [{ id: -1, source: "docs", source_id: "global-branch.md", content: "Unscoped repository text" }];
  },
});
require("../lib/stream");
stub(require.resolve("../lib/stream"), {
  buildStreamingResponse: (prompt: string, sources: unknown) => Response.json({ prompt, sources }),
});
const agents: typeof import("../app/api/agents/route") = require("../app/api/agents/route");
const agent: typeof import("../app/api/agents/[id]/route") = require("../app/api/agents/[id]/route");
const runs: typeof import("../app/api/agents/[id]/runs/route") = require("../app/api/agents/[id]/runs/route");
const run: typeof import("../app/api/agents/[id]/runs/[runId]/route") = require("../app/api/agents/[id]/runs/[runId]/route");
const trigger: typeof import("../app/api/agents/[id]/run/route") = require("../app/api/agents/[id]/run/route");
const scan: typeof import("../app/api/agents/[id]/scan/route") = require("../app/api/agents/[id]/scan/route");
const decisions: typeof import("../app/api/decisions/route") = require("../app/api/decisions/route");
const extract: typeof import("../app/api/extract/route") = require("../app/api/extract/route");
const memory: typeof import("../app/api/memory/route") = require("../app/api/memory/route");
const foresight: typeof import("../app/api/foresight/route") = require("../app/api/foresight/route");
const retrieval: typeof import("../lib/retrieval") = require("../lib/retrieval");
const handlers: typeof import("../lib/handlers") = require("../lib/handlers");
const chat: typeof import("../app/api/chat/route") = require("../app/api/chat/route");
/* eslint-enable @typescript-eslint/no-require-imports */

beforeEach(() => {
  cookie = JSON.stringify(owner);
  agentActions = [];
  branchLookups = 0;
  db.exec(`
    DELETE FROM source_review_acknowledgments;
    DELETE FROM agent_runs;
    DELETE FROM agents;
    DELETE FROM decisions;
    DELETE FROM chat_messages;
    DELETE FROM chat_conversations;
    DELETE FROM documents;
    DELETE FROM projects;
    DELETE FROM members;
    DELETE FROM teams;
    INSERT INTO teams (id, name) VALUES (1, 'Team A'), (2, 'Team B');
    INSERT INTO members (id, team_id, name, role) VALUES (10, 1, 'A', 'Admin'), (20, 2, 'B', 'Admin');
    INSERT INTO projects (id, team_id, name, owner_member_id, jira_base_url, jira_email, jira_token)
      VALUES (100, 1, 'Local project', 10, 'https://jira.example.invalid', 'demo@example.invalid', '${jiraToken}'),
             (101, 1, 'Sample: NimbusPay', 10, NULL, NULL, '${jiraToken}'),
             (200, 2, 'Other team project', 20, NULL, NULL, NULL);
    INSERT INTO chat_conversations (id, project_id, title)
      VALUES (1, 100, 'Local conversation'), (2, 101, 'Sibling conversation'), (3, 200, 'Other team conversation');
    INSERT INTO chat_messages (conversation_id, role, content) VALUES (2, 'user', 'Sibling message');
    INSERT INTO documents (project_id, source, source_id, content, embedding)
      VALUES (100, 'jira', 'SHARED-1', 'Old local issue', '[0,1]'),
             (200, 'jira', 'SHARED-1', 'Other team issue', '[1,0]');
    INSERT INTO agents (id, project_id, type, name, enabled)
      VALUES (1, 100, 'scrum', 'Local agent', 0), (2, 101, 'scrum', 'Sibling agent', 0),
             (3, 200, 'scrum', 'Other team agent', 0), (4, 100, 'scrum', 'Second local agent', 0);
    INSERT INTO agent_runs (id, agent_id, status, log)
      VALUES (10, 1, 'done', 'Local log'), (20, 2, 'done', 'Sibling log'), (40, 4, 'done', 'Second local log');
    INSERT INTO decisions (id, project_id, title)
      VALUES (1, 100, 'Local decision'), (2, 101, 'Sibling decision'), (3, 200, 'Other team decision');
  `);
});

test("agent list without an active project exposes no runs", async () => {
  cookie = JSON.stringify({ ...owner, projectId: null });
  assert.deepEqual(await (await agents.GET()).json(), { agents: [] });
});

test("an agent cannot be created without a project", async () => {
  cookie = JSON.stringify({ ...owner, projectId: null });
  assert.equal((await agents.POST(request({ type: "scrum" }))).status, 400);
  assert.equal(db.prepare("SELECT id FROM agents WHERE project_id IS NULL").get(), undefined);
});

for (const [name, handle] of [
  ["agent detail", agent.GET], ["run history", runs.GET],
  ["manual run", trigger.POST], ["transcript scan", scan.POST],
  ["agent deletion", agent.DELETE],
] as const) {
  test(`${name} rejects an agent in a sibling project`, async () => {
    assert.equal((await handle(request({}), params(2))).status, 404);
    assert.deepEqual(agentActions, []);
    assert.ok(db.prepare("SELECT id FROM agent_runs WHERE id = 20").get());
  });
}

test("run polling requires both the active project and the correct agent", async () => {
  const poll = (id: number, runId: number) => run.GET(request({}), {
    params: Promise.resolve({ id: String(id), runId: String(runId) }),
  });
  assert.equal((await (await poll(1, 10)).json()).run.log, "Local log");
  assert.equal((await poll(2, 20)).status, 404);
  assert.equal((await poll(1, 40)).status, 404);
});

test("the active project's agents still list, return history, and accept manual actions", async () => {
  const { agents: rows } = await (await agents.GET()).json();
  assert.deepEqual(rows.map((row: { id: number }) => row.id), [4, 1]);
  assert.equal((await (await runs.GET(request({}), params(1))).json()).runs[0].log, "Local log");
  assert.equal((await trigger.POST(request({}), params(1))).status, 200);
  assert.equal((await scan.POST(request({}), params(1))).status, 200);
  assert.deepEqual(agentActions, ["run", "scan"]);
});

test("decision API returns only active project decisions and no decisions without a selection", async () => {
  assert.deepEqual((await (await decisions.GET()).json()).decisions.map((row: { id: number }) => row.id), [1]);
  cookie = JSON.stringify({ ...owner, projectId: null });
  assert.deepEqual(await (await decisions.GET()).json(), { decisions: [] });
});

test("chat decision cards return no decisions without an active project", async () => {
  assert.equal((await handlers.runDecisions(owner)).cards?.items.length, 1);
  assert.deepEqual((await handlers.runDecisions({ ...owner, projectId: null })).cards?.items, []);
});

test("legacy decision extraction is project-scoped and preserves decisions when there are no sources", async () => {
  db.exec("DELETE FROM documents");
  cookie = JSON.stringify({ ...owner, projectId: null });
  assert.equal((await extract.POST()).status, 400);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM decisions").pluck().get(), 3);
  cookie = JSON.stringify(owner);
  assert.equal((await extract.POST()).status, 200);
  assert.deepEqual(db.prepare("SELECT id FROM decisions ORDER BY id").all(), [{ id: 1 }, { id: 2 }, { id: 3 }]);
});

test("vector search excludes another project's document even when it scores higher", async () => {
  assert.deepEqual(retrieval.searchWithVector([1, 0], 8, 100).map((doc) => doc.content), ["Old local issue"]);
  assert.deepEqual(retrieval.searchWithVector([1, 0], 8, null), []);
  assert.deepEqual(retrieval.searchWithVector([1, 0]), []);
  assert.deepEqual(await retrieval.search("SHARED-1", 8, null), []);
});

test("quarantined documents stay out of vector search and exact ticket boosting", async () => {
  db.exec(`
    INSERT INTO documents (project_id, source, source_id, content, embedding, quarantined_at)
      VALUES (100, 'drive', 'crm360/private.md', 'Hidden history refers to SHARED-1', '[1,0]', '2026-12-19');
  `);
  assert.deepEqual(retrieval.searchWithVector([1, 0], 8, 100).map((doc) => doc.content), ["Old local issue"]);
  db.prepare("UPDATE documents SET embedding = NULL WHERE quarantined_at IS NOT NULL").run();
  const memoryResult = await handlers.runMemory("SHARED-1", owner);
  assert.match(memoryResult.prompt ?? "", /Old local issue/);
  assert.doesNotMatch(memoryResult.prompt ?? "", /Hidden history/);
});

test("chat saves the database document ID with retrieved source metadata", async () => {
  const documentId = db.prepare("SELECT id FROM documents WHERE project_id = 100 AND source_id = 'SHARED-1'")
    .pluck().get();
  const memoryResult = await handlers.runMemory("SHARED-1", owner);
  assert.equal(memoryResult.sources?.find((source) => source.source_id === "SHARED-1")?.document_id, documentId);
});

test("saved Chat sources open legacy snapshots, hide blocked copies, and never guess from a path alone", async () => {
  db.exec(`INSERT INTO documents (id, project_id, source, source_id, content, quarantined_at)
    VALUES (901, 100, 'drive', 'docs/blocked.md', 'Blocked snapshot text', '2026-12-19'),
           (902, 200, 'drive', 'docs/private.md', 'Foreign snapshot text', NULL),
           (903, 100, 'drive', 'docs/notes.md', 'Current replacement text', NULL),
           (904, 100, 'drive', NULL, 'Numbered source text', NULL),
           (905, 100, 'drive', 'docs/exact.md', 'Exact source text saved by ID', NULL)`);
  const save = db.prepare(`INSERT INTO chat_messages (conversation_id, role, content, sources)
    VALUES (1, 'assistant', 'Saved answer text', ?)`);
  save.run(JSON.stringify([
    { source_id: "docs/notes.md", content: "Saved before replacement" },
    { source_id: "docs/notes.md", title: "Only a path" },
    { source_id: "docs/blocked.md", content: "Blocked snapshot text" },
    { source_id: "docs/private.md", document_id: 902, content: "Foreign snapshot text" },
    { source_id: null, document_id: 904 },
    { document_id: 905 },
  ]));
  const { messages } = await (await conversation.GET(new Request("http://localhost"), params(1))).json();
  const [legacy, pathOnly, blocked, foreign, numbered, exactWithoutPath] = messages[0].sources;
  assert.equal(legacy.content, "Saved before replacement");
  assert.ok(pathOnly.unavailable_reason);
  assert.ok(blocked.unavailable_reason);
  assert.ok(foreign.unavailable_reason);
  assert.doesNotMatch(JSON.stringify([pathOnly, blocked, foreign]), /Current replacement text|Blocked snapshot text|Foreign snapshot text/);
  assert.equal(numbered.source_id, "904");
  assert.equal(numbered.content, "Numbered source text");
  assert.equal(exactWithoutPath.source_id, "905");
  assert.equal(exactWithoutPath.content, "Exact source text saved by ID");
});

test("inline Chat citations use the sources attached to this answer and disable unsupported references", async () => {
  const { default: CitationText } = await import("../components/CitationText");
  const { SessionProvider } = await import("../components/SessionProvider");
  const { SourcesProvider } = await import("../components/SourcesProvider");
  const source = { source_id: "docs/notes.md", content: "Original snapshot" };
  const props = { text: "Read [docs/notes.md] or [docs/other.md].", onOpen() {} };
  const render = (sources: (typeof source)[]) => renderToStaticMarkup(createElement(SessionProvider, null,
    createElement(SourcesProvider, null, createElement(CitationText, { ...props, sources })),
  ));
  const single = render([source]);
  assert.match(single, /<button(?![^>]*disabled)[^>]*>docs\/notes\.md<\/button>/);
  assert.match(single, /<button[^>]*disabled[^>]*>docs\/other\.md<\/button>/);
  assert.match(render([source, { ...source, content: "Another version" }]),
    /<button[^>]*disabled[^>]*>docs\/notes\.md<\/button>/);
});

function seedSavedSourceReview() {
  db.exec(`
    INSERT INTO documents (id, project_id, source, source_id, content, quarantined_at)
      VALUES (901, 100, 'drive', 'crm360/design.md', 'Local source content', '2026-12-19'),
             (902, 101, 'drive', 'crm360/design.md', 'Sibling source content', '2026-12-19');
    UPDATE decisions SET decision = 'Saved decision text', source_ids = '["crm360/design.md"]' WHERE id = 1;
    INSERT INTO chat_messages (id, conversation_id, role, content, meta, sources)
      VALUES (91, 1, 'assistant', 'Saved answer text',
        '{"sources":[{"source":"drive","source_id":"crm360/design.md","document_id":901}]}', NULL),
             (92, 1, 'user', 'Question',
        '{"sources":[{"source":"drive","source_id":"crm360/design.md","document_id":901}]}', NULL),
             (93, 1, 'assistant', 'Answer with no source', NULL, NULL),
             (94, 1, 'assistant', 'Older answer', NULL,
        '[{"source":"docs","source_id":"docs/removed.md"}]');
  `);
}

test("Decisions returns current source-review flags only for the active project and preserves saved text", async () => {
  seedSavedSourceReview();
  const load = async () => (await (await decisions.GET()).json()).decisions;
  const [decision] = await load();
  assert.equal(decision.decision, "Saved decision text");
  assert.deepEqual(decision.sourceReview, [
    { sourceId: "crm360/design.md", status: "quarantined-source", documentIds: [901] },
  ]);
  assert.equal(JSON.stringify(decision.sourceReview).includes("Local source content"), false);
  db.exec("UPDATE documents SET quarantined_at = NULL WHERE id = 901");
  assert.deepEqual((await load())[0].sourceReview, [
    { sourceId: "crm360/design.md", status: "possible-shared-source", documentIds: [901] },
  ]);
  assert.equal(db.prepare("SELECT decision FROM decisions WHERE id = 1").pluck().get(), "Saved decision text");
});

test("Chat returns review flags for current and legacy assistant metadata, with answer text intact", async () => {
  seedSavedSourceReview();
  const response = await conversation.GET(new Request("http://localhost"), params(1));
  assert.equal(response.status, 200);
  const { messages } = await response.json();
  assert.deepEqual(messages.map((message: { content: string; sourceReview: unknown }) => [
    message.content, message.sourceReview,
  ]), [
    ["Saved answer text", [{ sourceId: "crm360/design.md", status: "quarantined-source", documentIds: [901] }]],
    ["Question", []],
    ["Answer with no source", []],
    ["Older answer", [{ sourceId: "docs/removed.md", status: "legacy-path-only", documentIds: [] }]],
  ]);
  const denied = await conversation.GET(new Request("http://localhost"), params(2));
  assert.equal(denied.status, 404);
  assert.equal(await denied.text(), '{"error":"Conversation not found."}');
});

test("marking a decision reviewed is shared with the project and preserves the decision", async () => {
  seedSavedSourceReview();
  const load = async () => (await (await decisions.GET()).json()).decisions[0];
  const before = db.prepare("SELECT * FROM decisions WHERE id = 1").get();
  const decision = await load();
  assert.equal(typeof decision.sourceReviewState?.version, "string");
  assert.equal(decision.sourceReviewState.reviewedAt, null);
  const { POST } = await import("../app/api/source-reviews/route");
  const input = { type: "decision", id: 1, version: decision.sourceReviewState.version };
  const response = await POST(request(input));
  assert.equal(response.status, 200);
  const state = (await response.json()).sourceReviewState;
  assert.equal(state.reviewedBy, "A");
  assert.ok(state.reviewedAt);
  assert.deepEqual((await load()).sourceReviewState, state);
  assert.deepEqual(db.prepare("SELECT * FROM decisions WHERE id = 1").get(), before);

  db.exec("INSERT INTO members (id, team_id, name) VALUES (11, 1, 'Another member')");
  cookie = JSON.stringify({ ...owner, memberId: 11 });
  assert.deepEqual((await load()).sourceReviewState, state);
  const repeated = await POST(request(input));
  assert.equal(repeated.status, 200);
  assert.deepEqual((await repeated.json()).sourceReviewState, state);
});

test("answer review leaves the saved answer intact and new flags require another review", async () => {
  seedSavedSourceReview();
  const load = async () => (await (await conversation.GET(request({}), params(1))).json()).messages[0];
  const before = db.prepare("SELECT * FROM chat_messages WHERE id = 91").get();
  const initial = (await load()).sourceReviewState;
  assert.equal(typeof initial?.version, "string");
  const { POST } = await import("../app/api/source-reviews/route");
  const input = { type: "answer", id: 91, version: initial.version };
  assert.equal((await POST(request(input))).status, 200);
  assert.ok((await load()).sourceReviewState.reviewedAt);
  db.exec("UPDATE documents SET quarantined_at = NULL WHERE id = 901");
  const changed = (await load()).sourceReviewState;
  assert.notEqual(changed.version, initial.version);
  assert.equal(changed.reviewedAt, null);
  assert.equal((await POST(request(input))).status, 409);
  assert.equal((await POST(request({ ...input, version: changed.version }))).status, 200);
  assert.ok((await load()).sourceReviewState.reviewedAt);
  assert.deepEqual(db.prepare("SELECT * FROM chat_messages WHERE id = 91").get(), before);
});

test("mark review rejects other projects, user messages, unflagged answers, and missing project context", async () => {
  seedSavedSourceReview();
  db.exec("INSERT INTO chat_messages (id, conversation_id, role, content) VALUES (95, 2, 'assistant', 'Sibling answer')");
  const { POST } = await import("../app/api/source-reviews/route");
  const version = "0".repeat(64);
  for (const [type, id] of [["decision", 2], ["answer", 92], ["answer", 95]] as const) {
    assert.equal((await POST(request({ type, id, version }))).status, 404);
  }
  assert.equal((await POST(request({ type: "answer", id: 93, version }))).status, 409);
  db.exec("UPDATE chat_messages SET status = 'streaming' WHERE id = 91");
  const { messages } = await (await conversation.GET(request({}), params(1))).json();
  assert.equal(messages[0].sourceReviewState, null);
  const streaming = await POST(request({ type: "answer", id: 91, version }));
  assert.equal(streaming.status, 409);
  assert.match((await streaming.json()).error, /finish/);
  cookie = JSON.stringify({ ...owner, projectId: null });
  assert.equal((await POST(request({ type: "decision", id: 1, version }))).status, 400);
});

test("source review shows a review action or the saved reviewer without hiding the flags", async () => {
  const { default: SourceReview } = await import("../components/SourceReview");
  const flags = [{ sourceId: "crm360/design.md", status: "quarantined-source", documentIds: [901] }] as const;
  const props = { flags: flags.map((flag) => ({ ...flag, documentIds: [...flag.documentIds] })),
    record: "decision" as const, recordId: 1 };
  const pending = { version: "0".repeat(64), reviewedAt: null, reviewedBy: null };
  const initial = renderToStaticMarkup(createElement(SourceReview, { ...props, state: pending }));
  assert.match(initial, /Mark reviewed/);
  const reviewed = renderToStaticMarkup(createElement(SourceReview, {
    ...props, state: { ...pending, reviewedAt: "2026-12-19T10:00:00.000Z", reviewedBy: "A" },
  }));
  assert.match(reviewed, /Reviewed by A/);
  assert.match(reviewed, /Quarantined source/);
  assert.doesNotMatch(reviewed, /Mark reviewed/);
});

test("Needs Review lists flagged decisions and saved answers only in the active project", async () => {
  seedSavedSourceReview();
  db.exec(`
    UPDATE decisions SET title = 'Sibling private decision', source_ids = '["crm360/design.md"]' WHERE id = 2;
    INSERT INTO chat_messages (id, conversation_id, role, status, meta) VALUES
      (95, 2, 'assistant', 'done', '{"sources":[{"source_id":"crm360/design.md"}]}'),
      (96, 1, 'assistant', 'streaming', '{"sources":[{"source_id":"crm360/design.md"}]}');
  `);
  const { GET } = await import("../app/api/source-reviews/route");
  const response = await GET();
  assert.equal(response.status, 200);
  const { items, projectId } = await response.json();
  assert.equal(projectId, 100);
  assert.deepEqual(items.map(({ type, id, href }: { type: string; id: number; href: string }) => [type, id, href]).sort(), [
    ["answer", 91, "/?conversation=1&answer=91"],
    ["answer", 94, "/?conversation=1&answer=94"],
    ["decision", 1, "/decisions?decision=1"],
  ]);
  assert.doesNotMatch(JSON.stringify(items), /Saved decision text|Saved answer text|Sibling private decision|Sibling source content/);
  cookie = JSON.stringify({ ...owner, projectId: null });
  assert.deepEqual(await (await GET()).json(), { projectId: null, items: [], reviewedItems: [] });
});

test("the clicked review record takes precedence over an earlier fragment", async () => {
  const { reviewTargetId } = await import("../lib/reviewLinks");
  assert.equal(reviewTargetId("?conversation=21&answer=108", "#answer-103#answer-108", "answer"), "answer-108");
  assert.equal(reviewTargetId("?decision=12", "#decision-11", "decision"), "decision-12");
  assert.equal(reviewTargetId("?conversation=21", "#answer-103", "answer"), "answer-103");
  assert.equal(reviewTargetId("", "#decision-12", "decision"), "decision-12");
  assert.equal(reviewTargetId("?answer=abc", "#answer-103", "answer"), null);
});

test("Needs Review drops acknowledged items for the project and brings back items with changed flags", async () => {
  seedSavedSourceReview();
  const { GET, POST } = await import("../app/api/source-reviews/route");
  const list = async () => (await (await GET()).json()).items;
  const [decision] = (await (await decisions.GET()).json()).decisions;
  const [answer] = (await (await conversation.GET(request({}), params(1))).json()).messages;
  assert.equal((await list()).length, 3);
  assert.equal((await POST(request({ type: "decision", id: 1, version: decision.sourceReviewState.version }))).status, 200);
  assert.equal((await POST(request({ type: "answer", id: 91, version: answer.sourceReviewState.version }))).status, 200);
  db.exec("INSERT INTO members (id, team_id, name) VALUES (11, 1, 'Another member')");
  cookie = JSON.stringify({ ...owner, memberId: 11 });
  assert.deepEqual((await list()).map(({ id }: { id: number }) => id), [94]);
  db.exec("UPDATE documents SET quarantined_at = NULL WHERE id = 901");
  assert.deepEqual((await list()).map(({ id }: { id: number }) => id).sort((a: number, b: number) => a - b), [1, 91, 94]);
});

test("Reviewed lists decisions and answers with their reviewer, time, and original links", async () => {
  seedSavedSourceReview();
  const { GET, POST } = await import("../app/api/source-reviews/route");
  const queue = async () => (await (await GET()).json());
  assert.deepEqual((await queue()).reviewedItems, []);
  const [decision] = (await (await decisions.GET()).json()).decisions;
  const [answer] = (await (await conversation.GET(request({}), params(1))).json()).messages;
  assert.equal((await POST(request({ type: "decision", id: 1, version: decision.sourceReviewState.version }))).status, 200);
  db.exec("INSERT INTO members (id, team_id, name) VALUES (11, 1, 'Second reviewer')");
  cookie = JSON.stringify({ ...owner, memberId: 11 });
  assert.equal((await POST(request({ type: "answer", id: 91, version: answer.sourceReviewState.version }))).status, 200);
  db.exec(`UPDATE decisions SET source_ids = '["crm360/design.md"]' WHERE id = 2`);
  cookie = JSON.stringify({ ...owner, projectId: 101 });
  const [siblingDecision] = (await (await decisions.GET()).json()).decisions;
  assert.equal((await POST(request({
    type: "decision", id: 2, version: siblingDecision.sourceReviewState.version,
  }))).status, 200);
  assert.deepEqual((await queue()).reviewedItems.map(({ id }: { id: number }) => id), [2]);
  cookie = JSON.stringify({ ...owner, memberId: 11 });
  db.exec(`
    UPDATE source_review_acknowledgments SET reviewed_at = '2026-12-19T08:00:00.000Z' WHERE record_type = 'decision' AND project_id = 100;
    UPDATE source_review_acknowledgments SET reviewed_at = '2026-12-19T09:00:00.000Z' WHERE record_type = 'answer';
  `);
  const { items, reviewedItems } = await queue();
  assert.deepEqual(items.map(({ id }: { id: number }) => id), [94]);
  assert.deepEqual(reviewedItems.map((item: { id: number; href: string; reviewedBy: string; reviewedAt: string }) =>
    [item.id, item.href, item.reviewedBy, item.reviewedAt]), [
    [91, "/?conversation=1&answer=91", "Second reviewer", "2026-12-19T09:00:00.000Z"],
    [1, "/decisions?decision=1", "A", "2026-12-19T08:00:00.000Z"],
  ]);

  db.exec("UPDATE documents SET quarantined_at = NULL WHERE id = 901");
  const changed = await queue();
  assert.deepEqual(changed.reviewedItems, []);
  assert.deepEqual(changed.items.map(({ id }: { id: number }) => id).sort((a: number, b: number) => a - b), [1, 91, 94]);
});

test("Reviewed tab renders the reviewer, timestamp, and original decision link", async () => {
  const { default: ReviewQueue } = await import("../components/ReviewQueue");
  const markup = renderToStaticMarkup(createElement(ReviewQueue, {
    activeTab: "reviewed",
    onTabChange: () => {},
    items: [{ id: 94, title: "Pending conversation", type: "answer", href: "/?conversation=1&answer=94", flagCount: 1 }],
    reviewedItems: [{
      id: 1, title: "Reviewed decision", type: "decision", href: "/decisions?decision=1", flagCount: 1,
      reviewedAt: "2026-12-19T08:00:00.000Z", reviewedBy: "Second reviewer",
    }],
  }));
  assert.match(markup, /<button[^>]*aria-pressed="true"[^>]*>Reviewed</);
  assert.match(markup, /href="\/decisions\?decision=1"/);
  assert.match(markup, /Reviewed by Second reviewer/);
  assert.match(markup, /<time[^>]*dateTime="2026-12-19T08:00:00\.000Z"/i);
  assert.doesNotMatch(markup, /Pending conversation/);
});

test("undoing a decision or answer review moves it to Needs Review and preserves the saved records", async () => {
  seedSavedSourceReview();
  const { GET, POST, DELETE } = await import("../app/api/source-reviews/route");
  const [decision] = (await (await decisions.GET()).json()).decisions;
  const [answer] = (await (await conversation.GET(request({}), params(1))).json()).messages;
  const readSaved = () => [
    db.prepare("SELECT * FROM decisions WHERE id = 1").get(),
    db.prepare("SELECT * FROM chat_messages WHERE id = 91").get(),
    db.prepare("SELECT * FROM documents WHERE id = 901").get(),
  ];
  const original = readSaved();
  for (const [type, record] of [["decision", decision], ["answer", answer]] as const) {
    assert.equal((await POST(request({ type, id: record.id, version: record.sourceReviewState.version }))).status, 200);
  }
  const { reviewedItems } = await (await GET()).json();
  assert.equal(reviewedItems.length, 2);
  for (const { id, type, undoToken } of reviewedItems) {
    assert.equal(typeof undoToken, "string");
    const result = await DELETE(undoReviewRequest({ id, type, undoToken }));
    assert.equal(result.status, 200);
    const { items, reviewedItems: remaining } = await result.json();
    assert.ok(items.some((item: { id: number; type: string }) => item.id === id && item.type === type));
    assert.equal(remaining.some((item: { id: number; type: string }) => item.id === id && item.type === type), false);
  }
  assert.deepEqual(readSaved(), original);
});

test("undo is limited to the original reviewer and cannot remove a later review of the same flags", async () => {
  seedSavedSourceReview();
  const { GET, POST, DELETE } = await import("../app/api/source-reviews/route");
  const [decision] = (await (await decisions.GET()).json()).decisions;
  const mark = { type: "decision", id: decision.id, version: decision.sourceReviewState.version };
  assert.equal((await POST(request(mark))).status, 200);
  const [first] = (await (await GET()).json()).reviewedItems;
  assert.equal(typeof first.undoToken, "string");
  const undo = { type: first.type, id: first.id, undoToken: first.undoToken };

  cookie = JSON.stringify({ ...owner, projectId: 101 });
  assert.equal((await DELETE(undoReviewRequest(undo))).status, 404);
  db.exec("INSERT INTO members (id, team_id, name) VALUES (11, 1, 'Another reviewer')");
  cookie = JSON.stringify({ ...owner, memberId: 11 });
  const [someoneElsesReview] = (await (await GET()).json()).reviewedItems;
  assert.equal(someoneElsesReview.undoToken, undefined);
  assert.equal((await DELETE(undoReviewRequest(undo))).status, 403);
  cookie = JSON.stringify(owner);
  assert.equal((await DELETE(undoReviewRequest(undo))).status, 200);
  assert.equal((await POST(request(mark))).status, 200);
  const [later] = (await (await GET()).json()).reviewedItems;
  assert.notEqual(later.undoToken, first.undoToken);
  assert.equal((await DELETE(undoReviewRequest(undo))).status, 409);
  assert.equal((await (await GET()).json()).reviewedItems[0].undoToken, later.undoToken);
});

test("reviews saved before undo was added can still be undone", async () => {
  seedSavedSourceReview();
  const { GET, POST, DELETE } = await import("../app/api/source-reviews/route");
  const [decision] = (await (await decisions.GET()).json()).decisions;
  assert.equal((await POST(request({
    type: "decision", id: 1, version: decision.sourceReviewState.version,
  }))).status, 200);
  db.exec("UPDATE source_review_acknowledgments SET review_token = NULL");
  const [legacy] = (await (await GET()).json()).reviewedItems;
  assert.equal(legacy.undoToken, legacy.reviewedAt);
  assert.equal((await DELETE(undoReviewRequest({
    type: "decision", id: 1, undoToken: legacy.undoToken,
  }))).status, 200);
});

test("Reviewed shows Undo Review outside the original-record link for the reviewer", async () => {
  const { default: ReviewQueue } = await import("../components/ReviewQueue");
  const row = {
    id: 1, title: "Reviewed decision", type: "decision" as const, href: "/decisions?decision=1",
    flagCount: 1, reviewedAt: "2026-12-19T08:00:00.000Z", reviewedBy: "A",
  };
  const markup = (undoToken?: string) => renderToStaticMarkup(createElement(ReviewQueue, {
    activeTab: "reviewed",
    onTabChange: () => {},
    onUndo: () => {},
    items: [],
    reviewedItems: [{ ...row, undoToken }],
  }));
  assert.match(markup("owned-review"), /<\/a>.*<button[^>]+>Undo Review<\/button>/);
  assert.doesNotMatch(markup(), /Undo Review/);
});

function undoReviewRequest(body: object) {
  return new Request("http://localhost/api/source-reviews", { method: "DELETE", body: JSON.stringify(body) });
}

test("source-review details explain each flag and stay hidden when there is nothing to flag", async () => {
  const { default: SourceReview } = await import("../components/SourceReview");
  const render = (flags: Parameters<typeof SourceReview>[0]["flags"]) =>
    renderToStaticMarkup(createElement(SourceReview, { flags, record: "answer" }));
  assert.equal(render([]), "");
  const markup = render([
    { sourceId: "crm360/design.md", status: "quarantined-source", documentIds: [901] },
    { sourceId: "docs/old.md", status: "possible-shared-source", documentIds: [902] },
    { sourceId: "docs/removed.md", status: "legacy-path-only", documentIds: [] },
  ]);
  assert.match(markup, /<summary[^>]*>.*Review 3 sources/);
  assert.match(markup, /Quarantined source/);
  assert.match(markup, /Possible shared import/);
  assert.match(markup, /Older source path/);
  assert.match(markup, /crm360\/design\.md/);
  assert.match(markup, /Document #901/);
  assert.match(markup, /doesn.t tell us which sources the answer used/);
  const decisionMarkup = renderToStaticMarkup(createElement(SourceReview, {
    record: "decision",
    flags: [{ sourceId: "crm360/design.md", status: "quarantined-source", documentIds: [901] }],
  }));
  assert.match(decisionMarkup, /Review 1 source</);
  assert.match(decisionMarkup, /decision’s saved sources/);
});

for (const [name, handle, body] of [
  ["memory", memory.POST, { question: "SHARED-1" }],
  ["foresight", foresight.POST, { proposal: "Change SHARED-1" }],
] as const) {
  test(`${name} requires a project before building a model prompt`, async () => {
    const response = await handle(request(body));
    assert.equal(response.status, 200);
    const { prompt, sources } = await response.json();
    assert.match(prompt, /Old local issue/);
    assert.doesNotMatch(prompt, /Other team issue/);
    assert.deepEqual(sources.map((doc: { content: string }) => doc.content), ["Old local issue"]);
    cookie = JSON.stringify({ ...owner, projectId: null });
    assert.equal((await handle(request(body))).status, 400);
  });
}

for (const [name, handle] of [["memory", handlers.runMemory], ["foresight", handlers.runForesight]] as const) {
  test(`chat ${name} excludes the globally configured repository`, async () => {
    const result = await handle("SHARED-1 on a feature branch", owner);
    assert.match(result.prompt ?? "", /Old local issue/);
    assert.doesNotMatch(result.prompt ?? "", /Unscoped repository text|Other team issue/);
    assert.equal(branchLookups, 0);
  });
}

function request(body: object) {
  return new Request("http://localhost", { method: "POST", body: JSON.stringify(body) });
}

function params(id: number) {
  return { params: Promise.resolve({ id: String(id) }) };
}

for (const [name, fetchProjectResponse] of [
  ["project listing", projects.GET],
  ["project creation", () => projects.POST(request({ name: "New project" }))],
  ["sample project load", sample.POST],
  ["session read", session.GET],
  ["session update", () => session.POST(request({ projectId: 100 }))],
] as const) {
  test(`${name} omits Jira credentials from project JSON`, async () => {
    const response = await fetchProjectResponse();
    assert.equal(response.status, 200);
    const body = await response.json();
    const records = body.projects ?? [body.project];
    assert.ok(records.length > 0);
    for (const record of records) {
      assert.equal(typeof record.name, "string");
      assert.equal(Object.hasOwn(record, "jira_token"), false);
    }
    assert.equal(JSON.stringify(body).includes(jiraToken), false);
  });
}

test("conversation listing is limited to the active project", async () => {
  const response = await conversations.GET();
  assert.deepEqual((await response.json()).conversations.map((row: { id: number }) => row.id), [1]);
});

test("conversation listing with no project returns an empty list", async () => {
  cookie = JSON.stringify({ ...owner, projectId: null });
  assert.deepEqual(await (await conversations.GET()).json(), { conversations: [] });
});

test("conversation detail hides sibling-project messages and serves active-project detail", async () => {
  assert.equal((await conversation.GET(new Request("http://localhost"), params(1))).status, 200);
  assert.equal((await conversation.GET(new Request("http://localhost"), params(2))).status, 404);
});

test("chat cannot append messages to a conversation in another project", async () => {
  const response = await chat.POST(request({ conversationId: 2, mode: "decisions", message: "Show decisions" }));
  assert.equal(response.status, 404);
  assert.deepEqual(db.prepare("SELECT content FROM chat_messages WHERE conversation_id = 2").all(), [
    { content: "Sibling message" },
  ]);
});

test("session update rejects a project belonging to another team", async () => {
  assert.equal((await session.POST(request({ projectId: 200 }))).status, 403);
  assert.deepEqual(JSON.parse(cookie!), owner);
});

test("session read ignores an active project that does not belong to the selected team", async () => {
  cookie = JSON.stringify({ ...owner, projectId: 200 });
  const response = await session.GET();
  assert.deepEqual((await response.json()).session, { ...owner, projectId: null });
});

test("switching the demo team clears its previous member and project selection", async () => {
  const response = await session.POST(request({ teamId: 2 }));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).session, { teamId: 2, memberId: null, projectId: null });
});

test("a team admin cannot delete a project in another team", async () => {
  const response = await project.DELETE(new Request("http://localhost"), params(200));
  assert.equal(response.status, 404);
  assert.ok(db.prepare("SELECT id FROM projects WHERE id = 200").get());
});

test("Jira import follows explicit links once, scopes preview, and removes stale links on refresh", async (t) => {
  const preview = await import("../app/api/agents/[id]/memory/route");
  const {findScrumDecisionMemory: lookup} = await import("../lib/agents/scrumDecisionMemory");
  let linked=true;
  let fields="";
  const link=(key:string, name="Relates")=>({type:{name},outwardIssue:{key}});
  t.mock.method(globalThis,"fetch",async (url:string)=>{
    fields=new URL(url).searchParams.get("fields") ?? "";
    return Response.json({issues:[
      {key:"SHARED-1",fields:{summary:"Mention SHARED-4",issuelinks:linked ?
        [link("SHARED-2"),link("SHARED-2"),link("SHARED-4","Blocks"),link("OTHER-5"),link("SHARED-99")] : []}},
      {key:"SHARED-2",fields:{summary:"Two",issuelinks:[{type:{name:"Relates"},inwardIssue:{key:"SHARED-3"}}]}},
      {key:"SHARED-3",fields:{summary:"Three"}},{key:"SHARED-4",fields:{summary:"Four"}},
    ]});
  });
  db.exec(`INSERT INTO decisions(id,project_id,decision,source_ids) VALUES
    (10,100,'Direct','["SHARED-1"]'), (11,100,'Related','["SHARED-2"]'),
    (12,100,'Two hops','["SHARED-3"]'),(13,100,'Mention','["SHARED-4"]'),
    (14,100,'Outside','["OTHER-5"]'),(15,200,'Private','["SHARED-2"]'),
    (16,100,'Not imported','["SHARED-99"]')`);
  const refresh=async()=>assert.equal((await jira.POST(request({projectKey:"SHARED"}))).status,200);
  await refresh();
  const get=async()=> (await (await preview.GET(new Request("http://localhost/api/agents/1/memory?ticket=SHARED-1"),
    {params:Promise.resolve({id:"1"})})).json()).decisions;
  const rows=await get();
  assert.deepEqual(rows.map((r:{id:number})=>r.id),[10,11]);
  assert.deepEqual(rows[1].relatedVia,{from:"SHARED-1",to:"SHARED-2"});
  assert.match(fields,/issuelinks/);
  assert.deepEqual(lookup(db,100,["SHARED-2"]).map(x=>x.entry.id),[11,12,10]);
  assert.deepEqual(lookup(db,200,["SHARED-1"]),[]);
  db.exec("UPDATE documents SET quarantined_at='today' WHERE project_id=100 AND source_id='SHARED-2'");
  assert.equal((await get()).length,1);
  db.exec("UPDATE documents SET quarantined_at=NULL WHERE project_id=100");
  linked=false;
  await refresh();
  assert.equal((await get()).length,1);
  linked=true;
  await refresh();
  assert.equal((await get()).length,2);
  db.exec("UPDATE projects SET jira_base_url='https://changed.example.invalid' WHERE id=100");
  assert.equal((await get()).length,1);
});

test("Jira import discards stale documents and links when the project changes connection",async t=>{
  t.mock.method(globalThis,"fetch",async()=>{
    db.exec("UPDATE projects SET jira_base_url='https://new.example.invalid' WHERE id=100");
    return Response.json({issues:[
      {key:"SHARED-1",fields:{summary:"Stale",issuelinks:[{type:{name:"Relates"},inwardIssue:{key:"SHARED-2"}}]}},
      {key:"SHARED-2",fields:{summary:"Also stale"}},
    ]});
  });
  assert.equal((await jira.POST(request({projectKey:"SHARED"}))).status,409);
  assert.deepEqual(db.prepare("SELECT content FROM documents WHERE project_id=100").pluck().all(),["Old local issue"]);
  assert.equal(db.prepare("SELECT count(*) FROM jira_ticket_links").pluck().get(),0);
});

test("Jira import replaces a ticket only within the active project", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(new URL(url).origin, "https://jira.example.invalid");
    return Response.json({
      issues: [{ key: "SHARED-1", fields: { summary: "Ticket", description: "Updated local issue" } }],
    });
  });
  const response = await jira.POST(request({ projectKey: "SHARED" }));
  assert.equal(response.status, 200);
  assert.deepEqual(db.prepare("SELECT project_id, content FROM documents ORDER BY project_id").all(), [
    { project_id: 100, content: "Updated local issue" },
    { project_id: 200, content: "Other team issue" },
  ]);
  assert.deepEqual(
    decodeEmbedding(db.prepare("SELECT embedding FROM documents WHERE project_id = 100").pluck().get()),
    [1, 0]
  );
});

test("Jira re-import preserves a decision's cited ticket while memory uses the updated ticket", async (t) => {
  const originalId = db.prepare("SELECT id FROM documents WHERE project_id = 100 AND source_id = 'SHARED-1'")
    .pluck().get();
  db.prepare(`UPDATE decisions SET source_ids = '["SHARED-1"]', source_document_id = ? WHERE id = 1`).run(originalId);
  t.mock.method(globalThis, "fetch", async () => Response.json({
    issues: [{ key: "SHARED-1", fields: { summary: "Ticket", description: "Revised Jira ticket body" } }],
  }));
  assert.equal((await jira.POST(request({ projectKey: "SHARED" }))).status, 200);

  const { GET } = await import("../app/api/decisions/[id]/sources/route");
  const url = new URL("http://localhost/api/decisions/1/sources?ref=SHARED-1");
  const result = await GET(new Request(url), params(1));
  assert.equal(result.status, 200);
  const { document } = await result.json();
  assert.equal(document.document_id, originalId);
  assert.equal(document.content, "Old local issue");
  assert.ok(document.superseded_at);
  assert.equal(document.source_deleted_at, null);
  assert.deepEqual(retrieval.searchWithVector([1, 0], 8, 100).map((doc) => doc.content), ["Revised Jira ticket body"]);
  assert.deepEqual((await handlers.runMemory("SHARED-1", owner)).sources?.map((doc) => doc.content), ["Revised Jira ticket body"]);
  assert.deepEqual(retrieval.searchWithVector([1, 0], 8, 200).map((doc) => doc.content), ["Other team issue"]);
});

test("an unchanged Jira re-import keeps the active ticket's document ID and one copy", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({
    issues: [{ key: "SHARED-1", fields: { summary: "Ticket", description: "Stable Jira ticket body", created: "2026-12-18" } }],
  }));
  const read = () => db.prepare("SELECT id, superseded_at FROM documents WHERE project_id = 100 AND source_id = 'SHARED-1'").all();
  assert.equal((await jira.POST(request({ projectKey: "SHARED" }))).status, 200);
  const firstImport = read();
  assert.equal(firstImport.length, 1);
  assert.equal((await jira.POST(request({ projectKey: "SHARED" }))).status, 200);
  assert.deepEqual(read(), firstImport);
});

test("Jira re-import retires only owner-confirmed deleted tickets and preserves every cited version", async (t) => {
  const saved = db.prepare("SELECT id FROM documents WHERE project_id = 100 AND source_id = 'SHARED-1'").pluck().get();
  db.prepare(`UPDATE decisions SET source_ids = '["SHARED-1"]', source_document_id = ? WHERE id = 1`).run(saved);
  db.exec(`
    INSERT INTO documents (id, project_id, source, source_id, content, embedding, superseded_at) VALUES
      (900, 100, 'jira', 'SHARED-1', 'An earlier cited ticket', '[1,0]', '2026-12-18'),
      (901, 100, 'jira', 'SHARED-2', 'Uncited deleted ticket', '[1,0]', NULL),
      (902, 100, 'jira', 'SHARED-3', 'Ticket missing from search only', '[1,0]', NULL);
    INSERT INTO decisions (id, project_id, source_ids, source_document_id) VALUES (90, 100, '["SHARED-1"]', 900);
  `);
  const lookups: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith("/search/jql")) return Response.json({ issues: [], isLast: false, nextPageToken: "more" });
    lookups.push(pathname.split("/").at(-1)!);
    return new Response(null, { status: 404 });
  });
  const reimport = () => jira.POST(request({ projectKey: "SHARED", confirmedDeletedIssueKeys: ["SHARED-1", "SHARED-2"] }));
  const response = await reimport();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).documentsRetired, 2);
  assert.deepEqual(lookups.sort(), ["SHARED-1", "SHARED-2"]);
  assert.deepEqual(retrieval.searchWithVector([1, 0], 20, 100).map((doc) => doc.content), ["Ticket missing from search only"]);
  assert.deepEqual(retrieval.searchWithVector([1, 0], 20, 200).map((doc) => doc.content), ["Other team issue"]);
  assert.ok(!db.prepare("SELECT 1 FROM documents WHERE id = 901").get());

  const { GET } = await import("../app/api/decisions/[id]/sources/route");
  const url = new URL("http://localhost/api/decisions/1/sources?ref=SHARED-1");
  for (const [decisionId, documentId, content] of [[1, saved, "Old local issue"], [90, 900, "An earlier cited ticket"]] as const) {
    const result = await GET(new Request(url), params(decisionId));
    assert.equal(result.status, 200);
    const { document } = await result.json();
    assert.equal(document.document_id, documentId);
    assert.equal(document.content, content);
    assert.ok(document.source_deleted_at);
  }
  assert.equal((await (await reimport()).json()).documentsRetired, 0);
});

test("Jira re-import ignores missing listings and rejects still-visible, inaccessible, or unrelated deletions", async (t) => {
  let lookupStatus = 200;
  let issueLookups = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (new URL(url).pathname.endsWith("/search/jql")) return Response.json({ issues: [], isLast: true });
    issueLookups++;
    return new Response(null, { status: lookupStatus });
  });
  assert.equal((await jira.POST(request({ projectKey: "SHARED" }))).status, 200);
  assert.equal(issueLookups, 0);
  const confirm = (key: string) => jira.POST(request({ projectKey: "SHARED", confirmedDeletedIssueKeys: [key] }));
  assert.equal((await confirm("OTHER-1")).status, 400);
  assert.equal(issueLookups, 0);
  assert.equal((await confirm("SHARED-1")).status, 409);
  lookupStatus = 403;
  assert.equal((await confirm("SHARED-1")).status, 502);
  assert.equal(issueLookups, 2);
  assert.deepEqual(retrieval.searchWithVector([1, 0], 20, 100).map((doc) => doc.content), ["Old local issue"]);
});

test("a confirmed Jira deletion labels saved Chat text after the uncited ticket row is removed", async (t) => {
  const docId = db.prepare("SELECT id FROM documents WHERE project_id = 100 AND source_id = 'SHARED-1'").pluck().get();
  const save = db.prepare("INSERT INTO chat_messages (conversation_id, role, content, meta) VALUES (?, 'assistant', ?, ?)");
  const metaFor = (source: string, content: string, document_id?: unknown) => JSON.stringify({
    sources: [{ source, source_id: "SHARED-1", content, document_id }],
  });
  save.run(1, "Original answer [SHARED-1]", metaFor("jira", "Old local issue", docId));
  save.run(1, "Older Jira answer [SHARED-1]", metaFor("jira", "Earlier saved ticket text"));
  save.run(1, "Other source [SHARED-1]", metaFor("upload", "Unrelated saved note"));
  save.run(3, "Other workspace [SHARED-1]", metaFor("jira", "Other team issue"));
  let jiraIssues: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => new URL(url).pathname.endsWith("/search/jql")
    ? Response.json({ issues: jiraIssues }) : new Response(null, { status: 404 }));
  const confirm = () => jira.POST(request({ projectKey: "SHARED", confirmedDeletedIssueKeys: ["SHARED-1"] }));
  const load = async (id: number) => (await (await conversation.GET(new Request("http://localhost"), params(id))).json()).messages;

  assert.equal((await confirm()).status, 200);
  assert.ok(!db.prepare("SELECT 1 FROM documents WHERE id = ?").get(docId));
  const [answer, older, unrelated] = await load(1);
  const [saved] = answer.sources;
  assert.equal(saved.document_id, docId);
  assert.equal(saved.content, "Old local issue");
  assert.match(saved.source_deleted_at, /^\d{4}-\d{2}-\d{2}T.*Z$/);
  assert.equal(older.sources[0].content, "Earlier saved ticket text");
  assert.equal(older.sources[0].source_deleted_at, saved.source_deleted_at);
  assert.equal(unrelated.sources[0].source_deleted_at, null);
  const { SlideOver } = await import("../components/SourcesProvider");
  const panel = renderToStaticMarkup(createElement(SlideOver, { doc: saved, onClose() {} }));
  assert.match(panel, /Jira ticket deleted/);
  assert.match(panel, /copy cited by this answer/);
  assert.ok(panel.includes(saved.source_deleted_at.slice(0, 10)));
  assert.match(panel, /Old local issue/);

  assert.equal((await confirm()).status, 200);
  assert.equal((await load(1))[0].sources[0].source_deleted_at, saved.source_deleted_at);
  cookie = JSON.stringify({ teamId: 2, memberId: 20, projectId: 200 });
  assert.equal((await load(3))[0].sources[0].source_deleted_at, null);
  cookie = JSON.stringify(owner);
  jiraIssues = [{ key: "SHARED-1", fields: { summary: "Returned ticket", description: "Newly available text" } }];
  assert.equal((await jira.POST(request({ projectKey: "SHARED" }))).status, 200);
  const [reopened] = (await load(1))[0].sources;
  assert.equal(reopened.source_deleted_at, null);
  assert.equal(reopened.content, "Old local issue");
});

test("re-confirming an already removed Jira ticket records a date for a saved Chat copy", async (t) => {
  db.exec("DELETE FROM documents WHERE project_id = 100 AND source_id = 'SHARED-1'");
  db.prepare("INSERT INTO chat_messages (conversation_id, role, content, sources) VALUES (1, 'assistant', ?, ?)")
    .run("Older answer", JSON.stringify([{ source_id: "SHARED-1", source: "jira", content: "Archived only in Chat" }]));
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    urls.push(new URL(url).pathname);
    return urls.at(-1)?.endsWith("/search/jql") ? Response.json({ issues: [] }) : new Response(null, { status: 404 });
  });
  const res = await jira.POST(request({ projectKey: "SHARED", confirmedDeletedIssueKeys: ["SHARED-1"] }));
  assert.equal(res.status, 200);
  assert.ok(urls.some((url) => url.endsWith("/issue/SHARED-1")));
  const { messages } = await (await conversation.GET(new Request("http://localhost"), params(1))).json();
  assert.ok(messages[0].sources[0].source_deleted_at);
  assert.equal(messages[0].sources[0].content, "Archived only in Chat");
});

test("Daily Scrum memory preview returns only eligible decisions for an exact ticket in the active project", async () => {
  db.exec(`
    INSERT INTO documents (id,project_id,source,source_id,content,quarantined_at) VALUES
      (990,100,'jira','SHARED-1','Quarantined source','2026-12-19'),
      (991,100,'docs','docs/legacy.md','Needs a source review',NULL);
    INSERT INTO decisions (id,project_id,title,decision,source_ids,source_document_id,ts) VALUES
      (91,100,'Matching decision','Keep retry bounded.','["SHARED-1"]',NULL,'2026-12-20'),
      (92,100,'Prefix only','Different ticket.','["SHARED-10"]',NULL,'2026-12-21'),
      (93,200,'Foreign decision','Private text.','["SHARED-1"]',NULL,'2026-12-21'),
      (94,100,'Quarantined decision','Hidden text.','["SHARED-1"]',990,'2026-12-21'),
      (95,100,'Flagged decision','Unreviewed legacy context.','["SHARED-1","docs/legacy.md"]',NULL,'2026-12-21'),
      (96,100,'Malformed sources','Do not break the search.','[',NULL,'2026-12-21');
    UPDATE agents SET type = 'tester' WHERE id = 4;
  `);
  const { GET } = await import("../app/api/agents/[id]/memory/route");
  const req = (ticket: string) => new Request(`http://localhost?${new URLSearchParams({ ticket })}`);
  const countChanges = () => db.prepare("SELECT total_changes()").pluck().get();
  const before = countChanges();
  const allowed = await GET(req(" shared-1 "), params(1));
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("Cache-Control"), "no-store");
  const result = await allowed.json();
  assert.equal(result.ticket, "SHARED-1");
  assert.deepEqual(result.decisions.map((item: { id: number; href: string; decision: string }) =>
    [item.id, item.href, item.decision]), [[91,"/decisions?decision=91","Keep retry bounded."]]);
  assert.equal((await GET(req("SHARED"), params(1))).status, 400);
  assert.equal((await GET(req("SHARED-1"), params(2))).status, 404);
  assert.equal((await GET(req("SHARED-1"), params(3))).status, 404);
  assert.equal((await GET(req("SHARED-1"), params(4))).status, 404);
  assert.equal(countChanges(), before);
});
