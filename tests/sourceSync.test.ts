import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, beforeEach, mock, test } from "node:test";
import { openSqliteFixture } from "./sqliteFixture";

type Selection = { teamId: number; memberId: number; projectId: number | null };
const atlas: Selection = { teamId: 1, memberId: 10, projectId: 100 };
const beacon: Selection = { teamId: 2, memberId: 20, projectId: 200 };
let selection: Selection | null;
let repoCalls: string[];
let repoFiles: string[];
let failRepoListing: boolean;
let unreadableRepoFiles: string[];
let extractionCalls: number;
let extractionPrompts: string[];
let failEmbedding: boolean;

process.env.TACIT_DEMO_MODE = "true";
delete process.env.GOOGLE_CLIENT_ID;
mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({
      get: () => selection ? { value: JSON.stringify(selection) } : undefined,
    }),
  },
});

const { db, close } = openSqliteFixture();
after(close);
process.env.TRANSCRIPTS_DIR = path.resolve("data/transcripts");

// Load route modules only after setting up the database and external adapters.
/* eslint-disable @typescript-eslint/no-require-imports */
function stub(modulePath: string, replacements: object) {
  require(modulePath);
  const cached = require.cache[modulePath]!;
  const original = cached.exports;
  cached.exports = { ...original, ...replacements };
  after(() => { cached.exports = original; });
}
stub(require.resolve("../lib/embeddings"), {
  embed: async (text: string) => {
    if (failEmbedding && text.includes("Atlas transcript")) throw new Error("Simulated embedding failure");
    return [1, 0];
  },
});
stub(require.resolve("../lib/gemini"), {
  generateJSON: async (prompt: string) => {
    extractionCalls++;
    extractionPrompts.push(prompt);
    return { has_decision: false };
  },
});
stub(require.resolve("../lib/github"), {
  validateRepository: async () => {},
  listRepoFiles: async (_ref: string, repo = "demo/global", options?: { requireComplete: boolean }) => {
    repoCalls.push(repo);
    if (failRepoListing) {
      if (options?.requireComplete) throw new Error("Simulated incomplete GitHub tree");
      return [];
    }
    return repoFiles;
  },
  getFileContent: async (file: string, _ref: string, repo = "demo/global") =>
    unreadableRepoFiles.includes(file) ? null : `Notes from ${repo}`,
});
const sync: typeof import("../app/api/sources/sync/route") = require("../app/api/sources/sync/route");
const decisionSource: typeof import("../app/api/decisions/[id]/sources/route") = require("../app/api/decisions/[id]/sources/route");
const conversation: typeof import("../app/api/conversations/[id]/route") = require("../app/api/conversations/[id]/route");
const { runExtractForProject }: typeof import("../lib/ingest") = require("../lib/ingest");
const { searchDocuments }: typeof import("../lib/retrieval") = require("../lib/retrieval");
/* eslint-enable @typescript-eslint/no-require-imports */

function writeDoc(file: string, content: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

writeDoc("data/projects/100/docs/notes.md", "# Atlas notes");
writeDoc("data/projects/100/transcripts/standup.md", "Atlas transcript");
writeDoc("data/projects/200/docs/notes.md", "# Beacon notes");
writeDoc("data/crm360/private.md", "# Shared CRM snapshot");
writeDoc("data/transcripts/private.md", "Shared transcript");

beforeEach(() => {
  selection = atlas;
  repoCalls = [];
  repoFiles = ["docs/notes.md"];
  failRepoListing = false;
  unreadableRepoFiles = [];
  extractionCalls = 0;
  extractionPrompts = [];
  failEmbedding = false;
  process.env.TACIT_SOURCE_REPOSITORIES = JSON.stringify({ 100: "acme/atlas", 200: "acme/beacon" });
  db.exec(`
    DELETE FROM documents;
    DELETE FROM decisions;
    DELETE FROM chat_messages;
    DELETE FROM chat_conversations;
    DELETE FROM decision_extraction_sources;
    DELETE FROM projects;
    DELETE FROM members;
    DELETE FROM teams;
    INSERT INTO teams (id, name) VALUES (1, 'Atlas team'), (2, 'Beacon team');
    INSERT INTO members (id, team_id, name) VALUES (10, 1, 'Owner'), (11, 1, 'Member'), (20, 2, 'Owner');
    INSERT INTO projects (id, team_id, name, owner_member_id)
      VALUES (100, 1, 'Atlas', 10), (200, 2, 'Beacon', 20);
    INSERT INTO decisions (project_id, title) VALUES (100, 'Recorded Atlas decision');
  `);
});

function contents(projectId: number) {
  return db.prepare("SELECT content FROM documents WHERE project_id = ? ORDER BY content")
    .pluck().all(projectId);
}

test("sync imports from each project's assigned folders and repo, even with matching filenames", async () => {
  selection = beacon;
  assert.equal((await sync.POST()).status, 200);
  selection = atlas;
  assert.equal((await sync.POST()).status, 200);
  assert.equal((await sync.POST()).status, 200);
  assert.deepEqual(repoCalls, ["acme/beacon", "acme/atlas", "acme/atlas"]);
  assert.deepEqual(contents(100), ["# Atlas notes", "Atlas transcript", "Notes from acme/atlas"]);
  assert.deepEqual(contents(200), ["# Beacon notes", "Notes from acme/beacon"]);
});

test("sync without a repository binding never falls back to the global repo or shared folders", async () => {
  delete process.env.TACIT_SOURCE_REPOSITORIES;
  assert.equal((await sync.POST()).status, 200);
  assert.deepEqual(repoCalls, []);
  assert.deepEqual(contents(100), ["# Atlas notes", "Atlas transcript"]);
});

test("sync rejects missing or cross-team project selections before reading sources", async () => {
  for (const rejected of [null, { ...atlas, projectId: null }, { ...atlas, projectId: 200 }]) {
    selection = rejected;
    assert.equal((await sync.POST()).status, 400);
  }
  assert.deepEqual(repoCalls, []);
  assert.deepEqual(db.prepare("SELECT content FROM documents").all(), []);
});

test("only the active project's owner can sync its sources", async () => {
  selection = { ...atlas, memberId: 11 };
  assert.equal((await sync.POST()).status, 403);
  assert.deepEqual(repoCalls, []);
  assert.deepEqual(contents(100), []);
});

test("the same GitHub repository cannot be assigned to multiple projects", async () => {
  process.env.TACIT_SOURCE_REPOSITORIES = JSON.stringify({ 100: "acme/atlas", 200: "Acme/Atlas" });
  assert.equal((await sync.POST()).status, 500);
  assert.deepEqual(repoCalls, []);
  assert.deepEqual(contents(100), []);
});

test("sync skips a folder link pointing into another project", async (t) => {
  const link = "data/projects/100/docs/linked-beacon";
  try {
    symlinkSync(path.resolve("data/projects/200/docs"), link, "junction");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "EPERM" && code !== "EACCES") throw error;
    t.skip("The test process cannot create filesystem links.");
    return;
  }
  t.after(() => unlinkSync(link));
  assert.equal((await sync.POST()).status, 200);
  assert.deepEqual(contents(100), ["# Atlas notes", "Atlas transcript", "Notes from acme/atlas"]);
});

test("sync ignores a linked text file before reading its contents", async (t) => {
  const docs = path.resolve("data/projects/100/docs");
  const linkedFile = path.join(docs, "linked-beacon.md");
  const readDirectory = fs.readdirSync.bind(fs);
  const readFile = fs.readFileSync.bind(fs);
  let linkRead = false;
  // Simulate a symlink for environments that cannot create filesystem links.
  t.mock.method(fs, "readdirSync", (directory: string, options: { withFileTypes: true }) => {
    const entries = readDirectory(directory, options);
    if (directory !== docs) return entries;
    return [...entries, {
      name: "linked-beacon.md",
      isDirectory: (): boolean => false,
      isFile: (): boolean => false,
      isSymbolicLink: (): boolean => true,
    }];
  });
  t.mock.method(fs, "readFileSync", (file: string, encoding: BufferEncoding) => {
    if (file === linkedFile) {
      linkRead = true;
      return "Beacon's linked content";
    }
    return readFile(file, encoding);
  });
  assert.equal((await sync.POST()).status, 200);
  assert.equal(linkRead, false);
  assert.deepEqual(contents(100), ["# Atlas notes", "Atlas transcript", "Notes from acme/atlas"]);
});

test("sync preserves decisions and does not send source contents for decision extraction", async () => {
  assert.equal((await sync.POST()).status, 200);
  assert.equal(extractionCalls, 0);
  assert.deepEqual(db.prepare("SELECT title FROM decisions WHERE project_id = 100").pluck().all(), [
    "Recorded Atlas decision",
  ]);
});

const notesFile = "data/projects/100/docs/notes.md";
const notesPath = "docs/notes.md";

function savedNotes() {
  return db.prepare("SELECT id, content FROM documents WHERE project_id = 100 AND source_id = ? ORDER BY id")
    .all(notesPath) as { id: number; content: string }[];
}

function citeNotes(documentId: number | null, ref = notesPath) {
  return db.prepare("INSERT INTO decisions (project_id, source_ids, source_document_id) VALUES (100, ?, ?)")
    .run(JSON.stringify([ref]), documentId).lastInsertRowid;
}

function openNotes(decisionId: number | bigint, ref = notesPath) {
  const url = new URL("http://localhost/api/decisions/sources");
  url.searchParams.set("ref", ref);
  return decisionSource.GET(new Request(url), { params: Promise.resolve({ id: String(decisionId) }) });
}

test("a changed file keeps each cited version open and limits retrieval and extraction to the current text", async (t) => {
  t.after(() => writeDoc(notesFile, "# Atlas notes"));
  assert.equal((await sync.POST()).status, 200);
  const [original] = savedNotes();
  const firstDecision = citeNotes(original.id);

  writeDoc(notesFile, "# Revised Atlas notes");
  assert.equal((await sync.POST()).status, 200);
  const response = await openNotes(firstDecision);
  assert.equal(response.status, 200);
  const firstSource = (await response.json()).document;
  assert.equal(firstSource.document_id, original.id);
  assert.equal(firstSource.content, original.content);
  assert.ok(firstSource.superseded_at);
  assert.equal(firstSource.source_deleted_at, null);
  const second = savedNotes().find((doc) => doc.content === "# Revised Atlas notes")!;
  const secondDecision = citeNotes(second.id);

  writeDoc(notesFile, "# Current Atlas notes");
  assert.equal((await sync.POST()).status, 200);
  assert.equal((await sync.POST()).status, 200);
  assert.deepEqual(savedNotes().map(({ content }) => content), [
    "# Atlas notes", "# Revised Atlas notes", "# Current Atlas notes",
  ]);
  assert.equal((await (await openNotes(firstDecision)).json()).document.document_id, original.id);
  assert.equal((await (await openNotes(secondDecision)).json()).document.document_id, second.id);
  assert.deepEqual(searchDocuments([1, 0], 20, 100).filter((doc) => doc.source_id === notesPath)
    .map((doc) => doc.content), ["# Current Atlas notes"]);

  await runExtractForProject(100);
  assert.ok(extractionPrompts.some((prompt) => prompt.includes("# Current Atlas notes")));
  assert.ok(extractionPrompts.every((prompt) => !/# (Atlas notes|Revised Atlas notes)/.test(prompt)));

  const legacy = await openNotes(citeNotes(null));
  assert.equal(legacy.status, 200);
  assert.equal((await legacy.json()).document.content, "# Current Atlas notes");
});

test("resyncing unchanged content keeps the document ID active and does not create another copy", async () => {
  assert.equal((await sync.POST()).status, 200);
  const original = savedNotes();
  const decision = citeNotes(original[0].id);
  assert.equal((await sync.POST()).status, 200);
  assert.deepEqual(savedNotes(), original);
  const response = await openNotes(decision);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).document.superseded_at, null);
});

test("sync retires deleted project files, keeps exact citations, and accepts a recreated file", async (t) => {
  const transcript = "data/projects/100/transcripts/standup.md";
  t.after(() => {
    writeDoc(notesFile, "# Atlas notes");
    writeDoc(transcript, "Atlas transcript");
  });
  selection = beacon;
  assert.equal((await sync.POST()).status, 200);
  selection = atlas;
  assert.equal((await sync.POST()).status, 200);
  const [original] = savedNotes();
  const decision = citeNotes(original.id);
  const legacy = citeNotes(null);
  db.exec(`INSERT INTO documents (project_id, source, source_id, content, embedding)
    VALUES (100, 'transcript', 'transcripts/standup.md', 'Manually captured standup', '[1,0]')`);

  unlinkSync(notesFile);
  unlinkSync(transcript);
  assert.equal((await sync.POST()).status, 200);
  assert.equal((await sync.POST()).status, 200);
  assert.deepEqual(searchDocuments([1, 0], 20, 100).map((doc) => doc.content).sort(),
    ["Manually captured standup", "Notes from acme/atlas"]);
  assert.ok(searchDocuments([1, 0], 20, 200).some((doc) => doc.content === "# Beacon notes"));
  assert.ok(!contents(100).includes("Atlas transcript"));
  const response = await openNotes(decision);
  assert.equal(response.status, 200);
  const source = (await response.json()).document;
  assert.equal(source.document_id, original.id);
  assert.equal(source.content, original.content);
  assert.ok(source.superseded_at);
  assert.equal((await openNotes(legacy)).status, 404);
  await runExtractForProject(100);
  assert.ok(extractionPrompts.every((prompt) => !/Atlas notes|Atlas transcript/.test(prompt)));

  writeDoc(notesFile, "# Recreated Atlas notes");
  assert.equal((await sync.POST()).status, 200);
  assert.deepEqual(savedNotes().map((doc) => doc.content), ["# Atlas notes", "# Recreated Atlas notes"]);
  assert.equal((await (await openNotes(decision)).json()).document.document_id, original.id);
  assert.equal((await (await openNotes(legacy)).json()).document.content, "# Recreated Atlas notes");
});

test("sync removes a GitHub file missing from a complete tree and preserves its exact citation", async () => {
  const ref = "github:acme/atlas/docs/notes.md";
  assert.equal((await sync.POST()).status, 200);
  const documentId = searchDocuments([1, 0], 20, 100).find((doc) => doc.source_id === ref)!.id;
  const decision = citeNotes(documentId, ref);
  repoFiles = [];
  assert.equal((await sync.POST()).status, 200);
  assert.ok(!searchDocuments([1, 0], 20, 100).some((doc) => doc.source_id === ref));
  const result = await openNotes(decision, ref);
  assert.equal(result.status, 200);
  const source = (await result.json()).document;
  assert.equal(source.document_id, documentId);
  assert.ok(source.source_deleted_at);
});

test("all cited copies show when their file disappears and become earlier versions when it returns", async (t) => {
  t.after(() => writeDoc(notesFile, "# Atlas notes"));
  assert.equal((await sync.POST()).status, 200);
  const [original] = savedNotes();
  const firstDecision = citeNotes(original.id);
  writeDoc(notesFile, "# Edited Atlas notes");
  assert.equal((await sync.POST()).status, 200);
  const edited = savedNotes()[1];
  const secondDecision = citeNotes(edited.id);

  unlinkSync(notesFile);
  assert.equal((await sync.POST()).status, 200);
  const before = (await (await openNotes(firstDecision)).json()).document;
  assert.match(before.source_deleted_at, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(before.document_id, original.id);
  assert.equal(before.content, original.content);
  const second = (await (await openNotes(secondDecision)).json()).document;
  assert.ok(second.source_deleted_at);
  assert.equal(second.content, edited.content);
  assert.equal((await sync.POST()).status, 200);
  assert.equal((await (await openNotes(firstDecision)).json()).document.source_deleted_at, before.source_deleted_at);

  writeDoc(notesFile, "# Returned Atlas notes");
  assert.equal((await sync.POST()).status, 200);
  for (const decision of [firstDecision, secondDecision]) {
    const source = (await (await openNotes(decision)).json()).document;
    assert.equal(source.source_deleted_at, null);
    assert.ok(source.superseded_at);
  }
});

test("saved Chat answers keep separate source copies through edits and deletion without a decision", async (t) => {
  t.after(() => writeDoc(notesFile, "# Atlas notes"));
  assert.equal((await sync.POST()).status, 200);
  const [original] = savedNotes();
  db.exec("INSERT INTO chat_conversations (id, project_id, member_id) VALUES (10, 100, 10)");
  const saveAnswer = db.prepare(`INSERT INTO chat_messages (conversation_id, role, content, meta)
    VALUES (10, 'assistant', ?, ?)`);
  saveAnswer.run(`Original answer [${notesPath}]`, JSON.stringify({ sources: [{
    document_id: original.id, source_id: notesPath, title: "Atlas notes", content: original.content,
  }] }));

  writeDoc(notesFile, "# Updated Chat notes");
  assert.equal((await sync.POST()).status, 200);
  const [edited] = savedNotes();
  saveAnswer.run(`Updated answer [${notesPath}]`, JSON.stringify({ sources: [{
    document_id: edited.id, source_id: notesPath, title: "Updated Chat notes", content: edited.content,
  }] }));
  unlinkSync(notesFile);
  assert.equal((await sync.POST()).status, 200);
  assert.deepEqual(savedNotes(), []);

  const response = await conversation.GET(new Request("http://localhost"), { params: Promise.resolve({ id: "10" }) });
  assert.equal(response.status, 200);
  const { messages } = await response.json();
  for (const [index, expected] of [original, edited].entries()) {
    const [source] = messages[index].sources;
    assert.equal(source.document_id, expected.id);
    assert.equal(source.content, expected.content);
    assert.equal(source.saved_with_answer, true);
    assert.equal(source.unavailable_reason, undefined);
  }
});

test("sync can identify an already archived file as deleted after it confirms the path is missing", async (t) => {
  t.after(() => writeDoc(notesFile, "# Atlas notes"));
  assert.equal((await sync.POST()).status, 200);
  const [original] = savedNotes();
  db.prepare("UPDATE documents SET superseded_at = '2026-12-19' WHERE id = ?").run(original.id);
  const decision = citeNotes(original.id);
  unlinkSync(notesFile);
  assert.equal((await sync.POST()).status, 200);
  const source = (await (await openNotes(decision)).json()).document;
  assert.ok(source.source_deleted_at);
  assert.equal(source.superseded_at, "2026-12-19");
});

test("an incomplete GitHub listing cannot retire files and a listed unreadable file stays active", async () => {
  assert.equal((await sync.POST()).status, 200);
  const snapshot = contents(100);
  failRepoListing = true;
  assert.equal((await sync.POST()).status, 500);
  assert.deepEqual(contents(100), snapshot);

  failRepoListing = false;
  unreadableRepoFiles = ["docs/notes.md"];
  assert.equal((await sync.POST()).status, 200);
  assert.deepEqual(contents(100), snapshot);
});

test("a failed embedding leaves the previous project snapshot intact", async () => {
  db.prepare("INSERT INTO documents (project_id, source, source_id, content) VALUES (100, 'drive', 'docs/notes.md', 'Previous notes')").run();
  failEmbedding = true;
  assert.equal((await sync.POST()).status, 500);
  assert.deepEqual(contents(100), ["Previous notes"]);
});

test("sync preserves an older transcript with the same filename and different content", async () => {
  db.prepare(`INSERT INTO documents (project_id, source, source_id, content)
    VALUES (100, 'transcript', 'transcripts/standup.md', 'Earlier standup from an unknown source')`).run();
  assert.equal((await sync.POST()).status, 200);
  assert.equal((await sync.POST()).status, 200);
  assert.deepEqual(contents(100), [
    "# Atlas notes",
    "Atlas transcript",
    "Earlier standup from an unknown source",
    "Notes from acme/atlas",
  ]);
});

test("sync keeps a quarantined transcript for review and extraction skips it", async () => {
  db.exec(`
    INSERT INTO documents (project_id, source, source_id, content, quarantined_at)
    VALUES (100, 'transcript', 'transcripts/standup.md', 'Quarantined external transcript', '2026-12-19');
  `);
  assert.equal((await sync.POST()).status, 200);
  assert.equal(db.prepare("SELECT content FROM documents WHERE quarantined_at IS NOT NULL").pluck().get(),
    "Quarantined external transcript");
  await runExtractForProject(100);
  assert.ok(extractionPrompts.some((prompt) => prompt.includes("Atlas transcript")));
  assert.ok(extractionPrompts.every((prompt) => !prompt.includes("Quarantined external transcript")));
});
