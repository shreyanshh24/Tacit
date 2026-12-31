import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { openSqliteFixture } from "./sqliteFixture";

const { db, close } = openSqliteFixture();
after(close);

beforeEach(() => {
  db.exec(`
    DELETE FROM decisions;
    DELETE FROM chat_messages;
    DELETE FROM chat_conversations;
    DELETE FROM documents;
    INSERT INTO documents (id, project_id, source, source_id, content) VALUES
      (1, 100, 'drive', 'crm360/design.md', 'Shared historical text'),
      (2, 200, 'drive', 'crm360/design.md', 'Shared historical text'),
      (3, 300, 'drive', 'crm360/design.md', 'A different copy'),
      (4, 100, 'docs', 'docs/adr.md', 'Old repo text'),
      (5, 100, 'docs', 'github:acme/atlas/docs/adr.md', 'Bound repo text'),
      (6, 100, 'transcript', 'transcripts/standup.md', 'A potentially valid standup'),
      (7, 100, 'upload', 'crm360/design.md', 'Manual capture'),
      (8, NULL, 'transcript', 'crm360/01_Meeting_Transcripts/standup.md', 'Unscoped standup');
    INSERT INTO documents (id, project_id, source, source_id, content, sync_origin)
      VALUES (9, 100, 'transcript', 'transcripts/new.md', 'Project-scoped standup', 'project_sync');
  `);
});

test("history review flags decisions and answer context without changing saved text", async () => {
  const { auditSharedSourceHistory } = await import("../lib/sourceAudit");
  setHistoryFixture();
  db.prepare("UPDATE documents SET quarantined_at = '2026-12-19' WHERE id = 1").run();
  const report = auditSharedSourceHistory(db);
  assert.deepEqual(report.decisions.map(({ id, references }) => [id, references.map((ref) => [
    ref.sourceId, ref.status, ref.documentIds,
  ])]), [
    // The decision stores a path also used by a manual capture in this project.
    [11, [["crm360/design.md", "possible-shared-source", [1]]]],
    [12, [["docs/deleted.md", "legacy-path-only", []]]],
  ]);
  assert.deepEqual(report.answers.map(({ id, conversationId, references }) => [
    id, conversationId, references.map((ref) => [ref.sourceId, ref.status, ref.documentIds]),
  ]), [
    [21, 10, [["crm360/design.md", "quarantined-source", [1]]]],
    [22, 10, [["transcripts/standup.md", "possible-shared-source", [6]]]],
    [24, 10, [["crm360/design.md", "possible-shared-source", [1]]]],
    [25, 20, [["crm360/design.md", "possible-shared-source", [2]]]],
  ]);
  assert.doesNotMatch(JSON.stringify(report), /Private decision|Private answer|Shared historical text/);
  assert.equal(db.prepare("SELECT decision FROM decisions WHERE id = 11").pluck().get(), "Private decision");
  assert.equal(db.prepare("SELECT content FROM chat_messages WHERE id = 21").pluck().get(), "Private answer");
});

test("an exact project document ID disambiguates reused paths, and replaced snapshots become path clues", async () => {
  const { auditSharedSourceHistory } = await import("../lib/sourceAudit");
  db.exec(`
    INSERT INTO documents (id, project_id, source, source_id, content, sync_origin)
      VALUES (31, 100, 'transcript', 'transcripts/standup.md', 'New version', 'project_sync');
    INSERT INTO chat_conversations (id, project_id) VALUES (30, 100);
    INSERT INTO chat_messages (id, conversation_id, role, meta) VALUES
      (31, 30, 'assistant', '{"sources":[{"source":"transcript","source_id":"transcripts/standup.md","document_id":31}]}'),
      (32, 30, 'assistant', '{"sources":[{"source":"transcript","source_id":"transcripts/standup.md","content":"Missing older version"}]}');
  `);
  const report = auditSharedSourceHistory(db);
  assert.deepEqual(report.answers.map(({ id, references }) => [id, references]), [[32, [{
    sourceId: "transcripts/standup.md", status: "legacy-path-only", documentIds: [],
  }]]]);
});

test("history review accounts for unscoped, malformed, and missing references", async () => {
  const { auditSharedSourceHistory } = await import("../lib/sourceAudit");
  setHistoryFixture();
  const report = auditSharedSourceHistory(db);
  assert.deepEqual(report.coverage, {
    decisions: { scanned: 4, unscoped: 1, withoutReferences: 1 },
    answers: { scanned: 7, unscoped: 1, withoutReferences: 1 },
  });
});

function setHistoryFixture() {
  db.exec(`
    INSERT INTO decisions (id, project_id, decision, source_ids) VALUES
      (11, 100, 'Private decision', '["crm360/design.md"]'),
      (12, 100, 'Unresolved path', '["docs/deleted.md"]'),
      (13, 100, 'Broken metadata', 'malformed'),
      (14, NULL, 'Unscoped decision', '["crm360/design.md"]');
    INSERT INTO chat_conversations (id, project_id) VALUES (10, 100), (20, 200), (30, NULL);
    INSERT INTO chat_messages (id, conversation_id, role, content, meta, sources) VALUES
      (21, 10, 'assistant', 'Private answer',
        '{"sources":[{"source":"drive","source_id":"crm360/design.md","content":"Shared historical text"}]}', NULL),
      (22, 10, 'assistant', 'Old sources format', NULL, '[{"source":"transcript","source_id":"transcripts/standup.md"}]'),
      (23, 10, 'assistant', 'Known clean source',
        '{"sources":[{"source":"upload","source_id":"crm360/design.md","document_id":7}]}', NULL),
      (24, 10, 'assistant', 'Decision card snapshot',
        '{"cards":{"type":"decisions","items":[{"source_ids":["crm360/design.md"]}]}}', NULL),
      (25, 20, 'assistant', 'Same path in another project', '{"sources":[{"source_id":"crm360/design.md"}]}', NULL),
      (26, 10, 'assistant', 'No usable metadata', '{bad', NULL),
      (27, 30, 'assistant', 'Unscoped answer', '{"sources":[{"source_id":"crm360/design.md"}]}', NULL),
      (28, 10, 'user', 'User text', '{"sources":[{"source_id":"crm360/design.md"}]}', NULL);
  `);
}

test("audit identifies old source patterns and exact copies without exposing content or changing rows", async () => {
  const { auditSharedSources } = await import("../lib/sourceAudit");
  const report = auditSharedSources(db);
  assert.deepEqual(report.map((row) => [row.id, row.reason, row.otherProjectCopies]), [
    [8, "legacy-crm360", 0],
    [1, "legacy-crm360", 1],
    [4, "legacy-repo-path", 0],
    [6, "ambiguous-transcript-path", 0],
    [2, "legacy-crm360", 1],
    [3, "legacy-crm360", 0],
  ]);
  assert.doesNotMatch(JSON.stringify(report), /Shared historical text|A potentially valid standup/);
  assert.equal(db.prepare("SELECT COUNT(*) FROM documents").pluck().get(), 9);
});

test("quarantine and restore apply only to the selected project and candidate row", async () => {
  const { auditSharedSources, setSharedSourceQuarantine } = await import("../lib/sourceAudit");
  assert.equal(setSharedSourceQuarantine(db, 200, 1, true), false);
  assert.equal(setSharedSourceQuarantine(db, 100, 7, true), false);
  assert.equal(setSharedSourceQuarantine(db, 100, 1, true), true);
  const report = auditSharedSources(db);
  assert.ok(report.find((row) => row.id === 1)?.quarantinedAt);
  assert.equal(report.find((row) => row.id === 2)?.quarantinedAt, null);
  assert.equal(db.prepare("SELECT content FROM documents WHERE id = 1").pluck().get(), "Shared historical text");
  assert.equal(setSharedSourceQuarantine(db, 100, 1, false), true);
  assert.equal(auditSharedSources(db).find((row) => row.id === 1)?.quarantinedAt, null);
});
