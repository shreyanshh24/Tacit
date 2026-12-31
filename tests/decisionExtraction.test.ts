import assert from "node:assert/strict";
import { after, beforeEach, mock, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { openSqliteFixture } from "./sqliteFixture";

process.env.TACIT_DEMO_MODE = "true";
delete process.env.GOOGLE_CLIENT_ID;
mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({
      get: () => ({ value: JSON.stringify({ teamId: 1, memberId: 10, projectId: 100 }) }),
    }),
  },
});

const { db, close } = openSqliteFixture();
after(close);
let extractDocument: (prompt: string) => Promise<unknown>;

// Replace only the model call. The route, database, and review service are real.
/* eslint-disable @typescript-eslint/no-require-imports */
const geminiPath = require.resolve("../lib/gemini");
require(geminiPath);
const geminiModule = require.cache[geminiPath]!;
const originalGemini = geminiModule.exports;
geminiModule.exports = { ...originalGemini, generateJSON: (prompt: string) => extractDocument(prompt) };
after(() => { geminiModule.exports = originalGemini; });
const decisions: typeof import("../app/api/decisions/route") = require("../app/api/decisions/route");
const reviews: typeof import("../app/api/source-reviews/route") = require("../app/api/source-reviews/route");
/* eslint-enable @typescript-eslint/no-require-imports */

beforeEach(() => {
  extractDocument = async () => ({ has_decision: false });
  db.exec(`
    DELETE FROM source_review_acknowledgments;
    DELETE FROM decision_extraction_sources;
    DELETE FROM documents;
    DELETE FROM decisions;
    DELETE FROM projects;
    DELETE FROM members;
    DELETE FROM teams;
    INSERT INTO teams (id, name) VALUES (1, 'Team Atlas');
    INSERT INTO members (id, team_id, name) VALUES (10, 1, 'Reviewer');
    INSERT INTO projects (id, team_id, name, owner_member_id)
      VALUES (100, 1, 'Atlas', 10), (200, 1, 'Beacon', 10);
    INSERT INTO decisions (id, project_id, title, decision, reasoning, source_ids)
      VALUES (7, 100, 'Keep audit history', 'Retain all verified decisions.', 'Reviewed by the team.', '["docs/history.md"]'),
             (8, 200, 'Other project decision', 'Keep this separate.', 'Other team context.', '[]');
  `);
});

function addDoc(id: number, content: string, sourceId: string | null, projectId = 100) {
  db.prepare("INSERT INTO documents (id, project_id, source, source_id, content, ts) VALUES (?, ?, 'docs', ?, ?, '2026-12-19')")
    .run(id, projectId, sourceId, content);
}

function readProjectDecisions() {
  return db.prepare("SELECT * FROM decisions WHERE project_id = 100 ORDER BY id").all();
}

test("a failed extraction preserves the saved decision, its ID, and its visible review history", async () => {
  addDoc(21, "A legacy source about preserving decisions.", "docs/history.md");
  const [existing] = (await (await decisions.GET()).json()).decisions;
  const marked = await reviews.POST(new Request("http://localhost/api/source-reviews", {
    method: "POST",
    body: JSON.stringify({ type: "decision", id: 7, version: existing.sourceReviewState.version }),
  }));
  assert.equal(marked.status, 200);
  const original = readProjectDecisions();
  const review = (await marked.json()).sourceReviewState;
  extractDocument = async () => { throw new Error("Synthetic provider failure"); };

  const response = await decisions.POST();
  assert.deepEqual(readProjectDecisions(), original);
  assert.deepEqual((await (await decisions.GET()).json()).decisions[0].sourceReviewState, review);
  assert.deepEqual((await (await reviews.GET()).json()).reviewedItems.map(({ id }: { id: number }) => id), [7]);
  assert.equal((await response.json()).failed, 1);

  extractDocument = async () => ({
    has_decision: true, title: "Archive review notes", decision: "Store review notes with decisions.",
  });
  assert.equal((await (await decisions.POST()).json()).decisions, 1);
  assert.deepEqual(readProjectDecisions()[0], original[0]);
  assert.deepEqual((await (await reviews.GET()).json()).reviewedItems.map(({ id }: { id: number }) => id), [7]);
});

test("repeating extraction preserves existing rows and skips already processed source text", async () => {
  addDoc(21, "Original source about retaining history.", "docs/history.md");
  addDoc(22, "New architecture decision from a ticket.", "ATLAS-22");
  let modelCalls = 0;
  extractDocument = async (prompt) => {
    modelCalls++;
    return prompt.includes("ATLAS-22") || prompt.includes("New architecture decision")
      ? { has_decision: true, title: "Use a durable queue", decision: "Write jobs before dispatch." }
      : { has_decision: true, title: "New wording for the title", decision: "  Retain all verified decisions. " };
  };
  const original = readProjectDecisions();
  const first = await (await decisions.POST()).json();
  const afterFirst = readProjectDecisions();
  db.exec("DELETE FROM documents WHERE id = 22");
  addDoc(24, "New architecture decision from a ticket.", "ATLAS-22");
  const repeat = await (await decisions.POST()).json();

  assert.deepEqual(afterFirst[0], original[0]);
  assert.equal(afterFirst.length, 2);
  assert.deepEqual(readProjectDecisions(), afterFirst);
  assert.equal(first.decisions, 1);
  assert.equal(repeat.decisions, 0);
  assert.equal(modelCalls, 2);
  assert.ok(db.prepare("SELECT 1 FROM decisions WHERE id = 8").get());
});

test("new decisions cite the actual project document, including a document with no source path", async () => {
  addDoc(21, "Source with a stable external reference.", "docs/shared.md");
  addDoc(22, "Source without an external reference.", null);
  addDoc(23, "Unrelated project source.", "OTHER-23", 200);
  addDoc(25, "Older copy with the same path.", "docs/shared.md");
  db.exec(`
    UPDATE documents SET sync_origin = 'project_sync' WHERE id = 21;
    UPDATE documents SET quarantined_at = '2026-12-19' WHERE id = 25;
  `);
  let modelCalls = 0;
  extractDocument = async (prompt) => {
    modelCalls++;
    return {
      has_decision: true,
      title: prompt.includes("without") ? "Without path" : "Named source",
      decision: prompt.includes("without") ? "Keep exact source IDs." : "Use the durable queue.",
      source_ids: ["OTHER-23"],
    };
  };
  assert.equal((await decisions.POST()).status, 200);
  const { decisions: records } = await (await decisions.GET()).json();
  const named = records.find((row: { title: string }) => row.title === "Named source");
  const unnamed = records.find((row: { title: string }) => row.title === "Without path");
  assert.deepEqual([named.source_ids, named.source_document_id], [["docs/shared.md"], 21]);
  assert.deepEqual(named.sourceReview, []);
  assert.deepEqual([unnamed.source_ids, unnamed.source_document_id], [["22"], 22]);
  assert.equal(modelCalls, 2);
});

test("concurrent extraction requests add one decision, and changed source text can add another", async () => {
  addDoc(21, "Initial queue decision.", "ATLAS-21");
  let modelCalls = 0;
  extractDocument = async () => {
    modelCalls++;
    await new Promise(resolve => setTimeout(resolve, 30));
    return { has_decision: true, title: "Queue", decision: "Use the durable queue." };
  };
  const responses = await Promise.all([decisions.POST(), decisions.POST()]);
  assert.equal(modelCalls, 1);
  const bodies = await Promise.all(responses.map((response) => response.json()));
  assert.deepEqual(bodies.map((body) => body.decisions).sort(), [0, 1]);
  const original = readProjectDecisions();
  assert.equal(original.length, 2);

  db.exec("UPDATE documents SET content = 'Revised queue decision.' WHERE id = 21");
  extractDocument = async () => ({ has_decision: true, title: "Retry", decision: "Retry only transient failures." });
  assert.equal((await (await decisions.POST()).json()).decisions, 1);
  assert.deepEqual(readProjectDecisions().slice(0, 2), original);
});

test("a decision source opens the exact saved document even when another copy uses the same path", async () => {
  addDoc(21, "Wrong copy in Atlas.", "docs/history.md");
  addDoc(22, "Exact source behind the decision.", "docs/history.md");
  addDoc(23, "Private copy in Beacon.", "docs/history.md", 200);
  db.exec("UPDATE decisions SET source_document_id = 22 WHERE id = 7");
  const { GET } = await import("../app/api/decisions/[id]/sources/route");
  const response = await GET(sourceRequest("docs/history.md"), decisionParams(7));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.projectId, 100);
  assert.equal(body.document.document_id, 22);
  assert.equal(body.document.content, "Exact source behind the decision.");
  assert.equal(Object.hasOwn(body.document, "embedding"), false);
  assert.equal(response.headers.get("Cache-Control"), "no-store");

  db.exec("DELETE FROM documents WHERE id = 22");
  assert.equal((await GET(sourceRequest("docs/history.md"), decisionParams(7))).status, 404);
});

test("a source lookup requires a saved reference and never returns another project's or quarantined content", async () => {
  addDoc(21, "Atlas source.", "docs/history.md");
  addDoc(22, "Quarantined Atlas source.", "docs/blocked.md");
  addDoc(23, "Private Beacon source.", "docs/history.md", 200);
  db.exec(`
    UPDATE decisions SET source_document_id = 23 WHERE id = 7;
    UPDATE decisions SET source_ids = '["docs/history.md"]', source_document_id = 23 WHERE id = 8;
    UPDATE documents SET quarantined_at = '2026-12-19' WHERE id = 22;
  `);
  const { GET } = await import("../app/api/decisions/[id]/sources/route");
  for (const id of [7, 8]) {
    const denied = await GET(sourceRequest("docs/history.md"), decisionParams(id));
    assert.equal(denied.status, 404);
    assert.doesNotMatch(await denied.text(), /Private Beacon source|Atlas source\./);
  }
  db.exec("UPDATE decisions SET source_document_id = NULL WHERE id = 7");
  assert.equal((await GET(sourceRequest("docs/blocked.md"), decisionParams(7))).status, 404);
  db.exec(`UPDATE decisions SET source_ids = '["docs/blocked.md"]', source_document_id = 22 WHERE id = 7`);
  const blocked = await GET(sourceRequest("docs/blocked.md"), decisionParams(7));
  assert.equal(blocked.status, 409);
  const message = await blocked.json();
  assert.match(message.error, /quarantined/i);
  assert.equal(message.document, undefined);
});

test("older decisions open an unambiguous project source and explain ambiguous paths", async () => {
  addDoc(21, "Only Atlas copy.", "docs/history.md");
  addDoc(23, "Private Beacon copy.", "docs/history.md", 200);
  const { GET } = await import("../app/api/decisions/[id]/sources/route");
  const response = await GET(sourceRequest("docs/history.md"), decisionParams(7));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).document.document_id, 21);
  addDoc(24, "A second Atlas copy.", "docs/history.md");
  const ambiguous = await GET(sourceRequest("docs/history.md"), decisionParams(7));
  assert.equal(ambiguous.status, 409);
  const body = await ambiguous.json();
  assert.match(body.error, /multiple documents/i);
  assert.equal(body.document, undefined);
});

test("a numbered source reference opens a document that has no external path", async () => {
  addDoc(22, "Document without a path.", null);
  db.exec(`UPDATE decisions SET source_ids = '["22"]', source_document_id = 22 WHERE id = 7`);
  const { GET } = await import("../app/api/decisions/[id]/sources/route");
  const response = await GET(sourceRequest("22"), decisionParams(7));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).document.content, "Document without a path.");
});

test("decision source chips are accessible open-source buttons", async () => {
  const { default: DecisionSources } = await import("../components/DecisionSources");
  const { SessionProvider } = await import("../components/SessionProvider");
  const { SourcesProvider } = await import("../components/SourcesProvider");
  const markup = renderToStaticMarkup(createElement(SessionProvider, null,
    createElement(SourcesProvider, null,
      createElement(DecisionSources, { decisionId: 7, sourceIds: ["docs/history.md", "docs/history.md"] }),
    ),
  ));
  assert.match(markup, /<button[^>]+aria-label="Open source docs\/history\.md"[^>]*>docs\/history\.md<\/button>/);
  assert.equal(markup.match(/aria-label="Open source/g)?.length, 1);
});

test("the source panel distinguishes a deleted file from an earlier version", async () => {
  const { SlideOver } = await import("../components/SourcesProvider");
  const doc = { source_id: "docs/history.md", content: "Original saved text", superseded_at: "2026-12-19" };
  const props = { onClose() {} };
  const older = renderToStaticMarkup(createElement(SlideOver, { ...props, doc }));
  assert.match(older, /Earlier version cited by this decision/);
  assert.doesNotMatch(older, /Source file deleted/);
  const deleted = renderToStaticMarkup(createElement(SlideOver, {
    ...props, doc: { ...doc, source_deleted_at: "2026-12-20T08:45:00.000Z" },
  }));
  assert.match(deleted, /Source file deleted/);
  assert.match(deleted, /<time[^>]*>2026-12-20<\/time>/);
  assert.match(deleted, /Original saved text/);
  assert.doesNotMatch(deleted, /Earlier version cited by this decision/);
  const deletedIssue = renderToStaticMarkup(createElement(SlideOver, {
    ...props,
    doc: { ...doc, source: "jira", source_id: "PROJ-1", source_deleted_at: "2026-12-20T08:45:00.000Z" },
  }));
  assert.match(deletedIssue, /Jira ticket deleted/);
  assert.match(deletedIssue, /Confirmed during re-import on/);
  assert.match(deletedIssue, /Original saved text/);
});

function sourceRequest(ref: string) {
  const url = new URL("http://localhost/api/decisions/sources");
  url.searchParams.set("ref", ref);
  return new Request(url);
}

function decisionParams(id: number) {
  return { params: Promise.resolve({ id: String(id) }) };
}

test("extract two documents at a time and skip unchanged content on repeat", async () => {
  for (const id of [21,22,23,24]) addDoc(id, "Record "+id, "docs/"+id+".md");
  let active = 0, peak = 0, calls = 0;
  extractDocument = async () => {
    calls++;
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 15));
    active--;
    return {has_decision:false};
  };
  await decisions.POST();
  await decisions.POST();
  assert.equal(calls, 4);
  assert.equal(peak, 2);
});
