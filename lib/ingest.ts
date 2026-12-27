import fs from "fs";
import path from "path";
import { createHash } from "node:crypto";
import { getDb, type DocumentRow } from "./db";
import { embed, encodeEmbedding } from "./embeddings";
import { generateJSON } from "./gemini";
import { extractionPrompt } from "./prompts";

interface SeedDoc {
  source: string;
  source_id: string;
  author: string;
  ts: string;
  title: string;
  content: string;
}

interface SeedTrigger {
  trigger_type: string;
  trigger_ref: string;
  person: string;
}

interface Seed {
  documents: SeedDoc[];
  interview_triggers: SeedTrigger[];
  demo_interview_answers: string[];
}

function loadSeed(): Seed {
  const p = path.join(process.cwd(), "data", "seed.json");
  return JSON.parse(fs.readFileSync(p, "utf-8"));
}

/**
 * Idempotent: wipe documents + interviews, reload seed docs with embeddings,
 * and create pending interview rows from triggers.
 */
export async function runIngest(): Promise<{
  documents: number;
  interviews: number;
}> {
  const db = getDb();
  const seed = loadSeed();

  db.exec("DELETE FROM documents;");

  const insertDoc = db.prepare(
    `INSERT INTO documents (source, source_id, author, ts, title, content, embedding)
     VALUES (@source, @source_id, @author, @ts, @title, @content, @embedding)`
  );

  for (const doc of seed.documents) {
    const embedding = encodeEmbedding(await embed(`${doc.title}\n${doc.content}`));
    insertDoc.run({ ...doc, embedding });
  }

  return {
    documents: seed.documents.length,
    interviews: 0,
  };
}

function textField(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function parseExtractedDecision(value: unknown) {
  if (!value || typeof value !== "object") throw new Error("Invalid decision extraction response.");
  const result = value as Record<string, unknown>;
  if (result.has_decision === false) return null;
  const decision = textField(result.decision);
  if (result.has_decision !== true || !decision) throw new Error("Decision extraction returned no decision text.");
  return {
    title: textField(result.title),
    decision,
    reasoning: textField(result.reasoning),
    alternatives: JSON.stringify(Array.isArray(result.alternatives) ? result.alternatives : []),
    people: JSON.stringify(Array.isArray(result.people) ? result.people : []),
    outcome: textField(result.outcome) ?? "unknown",
  };
}

function normalizedDecision(value: string) {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

type ExtractionDocument = Pick<DocumentRow, "id" | "source" | "source_id" | "ts" | "content">;

// Share only unfinished model work. Every caller still verifies eligibility
// and deduplicates inside its own transaction before saving.
const pending = new Map<string, Promise<unknown>>();

/** Add discoveries and leave existing decision rows and their reviews intact. */
export async function runExtractForProject(
  projectId: number
): Promise<{ decisions: number; failed: number; skipped: number }> {
  const db = getDb();
  const docs = db
    .prepare(`SELECT id, source, source_id, ts, content FROM documents
      WHERE project_id = ? AND quarantined_at IS NULL AND superseded_at IS NULL ORDER BY id`)
    .all(projectId) as ExtractionDocument[];
  const processed = db.prepare(`SELECT 1 FROM decision_extraction_sources
    WHERE project_id = ? AND source_key = ? AND content_hash = ?`);
  const remember = db.prepare(`INSERT INTO decision_extraction_sources
    (project_id, source_key, content_hash) VALUES (?, ?, ?)`);
  const eligibleDocument = db.prepare(`SELECT 1 FROM documents
    WHERE id = ? AND project_id = ? AND source = ? AND source_id IS ? AND content = ?
      AND quarantined_at IS NULL AND superseded_at IS NULL AND EXISTS (SELECT 1 FROM projects WHERE id = ?)`);
  const existingDecisions = db.prepare(`
    SELECT d.decision FROM decisions d WHERE d.project_id = ? AND d.decision IS NOT NULL AND (
      d.source_document_id = ? OR EXISTS (
        SELECT 1 FROM json_each(CASE WHEN json_valid(d.source_ids) THEN d.source_ids ELSE '[]' END) ref
        WHERE ref.type = 'text' AND ref.value = ?
      )
    )
  `);

  const insertDecision = db.prepare(
    `INSERT INTO decisions (title, decision, reasoning, alternatives, people, outcome, ts, source_ids, project_id, source_document_id)
     VALUES (@title, @decision, @reasoning, @alternatives, @people, @outcome, @ts, @source_ids, @project_id, @source_document_id)`
  );

  const save = db.transaction((
    doc: ExtractionDocument, sourceRef: string, sourceKey: string, hash: string,
    extracted: ReturnType<typeof parseExtractedDecision>,
  ) => {
    // Recheck after the model returns. Another run or source sync may have finished meanwhile.
    if (processed.get(projectId, sourceKey, hash) ||
        !eligibleDocument.get(doc.id, projectId, doc.source, doc.source_id, doc.content, projectId)) return "skipped";

    let added = false;
    if (extracted) {
      const normalized = normalizedDecision(extracted.decision);
      const existing = existingDecisions.all(projectId, doc.id, sourceRef) as { decision: string }[];
      if (!existing.some((row) => normalizedDecision(row.decision) === normalized)) {
        insertDecision.run({
          ...extracted,
          ts: doc.ts,
          source_ids: JSON.stringify([sourceRef]),
          project_id: projectId,
          source_document_id: doc.id,
        });
        added = true;
      }
    }
    remember.run(projectId, sourceKey, hash);
    return added ? "decisions" : "skipped";
  });

  const counts = { decisions: 0, failed: 0, skipped: 0 };
  const started = performance.now();
  let calls = 0;
  const queue = docs.values();
  async function worker() {
    for (const doc of queue) await extract(doc);
  }
  async function extract(doc: ExtractionDocument) {
    const sourceId = doc.source_id?.trim() ? doc.source_id : null;
    const sourceRef = sourceId ?? String(doc.id);
    const sourceKey = JSON.stringify([doc.source, sourceId, sourceId === null ? doc.id : null]);
    const hash = createHash("sha256").update(doc.content).digest("hex");
    try {
      if (processed.get(projectId, sourceKey, hash)) {
        counts.skipped++;
        return;
      }
      const key = JSON.stringify([projectId, doc.id, sourceKey, hash]);
      let request = pending.get(key);
      if (!request) {
        calls++;
        request = generateJSON(extractionPrompt(doc.content)).finally(() => pending.delete(key));
        pending.set(key, request);
      }
      const extracted = parseExtractedDecision(await request);
      counts[save.immediate(doc, sourceRef, sourceKey, hash, extracted)]++;
    } catch (e) {
      counts.failed++;
      console.error(`Decision extraction failed for project ${projectId}, document ${doc.id}:`, e);
    }
  }
  // Share the iterator so each worker takes the next available document.
  // Model calls overlap, while save.immediate still rechecks each source.
  await Promise.all([worker(), worker()]);
  if (process.env.NODE_ENV === "development") {
    console.info("[tacit] extraction", { ...counts, calls, totalMs: Math.round(performance.now() - started) });
  }
  return counts;
}

/**
 * Load the NimbusPay sample documents and add newly discovered decisions.
 */
export async function loadSampleIntoProject(
  projectId: number
): Promise<{ documents: number; interviews: number; decisions: number }> {
  const db = getDb();
  const seed = loadSeed();

  db.prepare("DELETE FROM documents WHERE project_id = ?").run(projectId);

  const insertDoc = db.prepare(
    `INSERT INTO documents (source, source_id, author, ts, title, content, embedding, project_id)
     VALUES (@source, @source_id, @author, @ts, @title, @content, @embedding, @project_id)`
  );
  for (const doc of seed.documents) {
    const embedding = encodeEmbedding(await embed(`${doc.title}\n${doc.content}`));
    insertDoc.run({ ...doc, embedding, project_id: projectId });
  }

  const ext = await runExtractForProject(projectId);
  return {
    documents: seed.documents.length,
    interviews: 0,
    decisions: ext.decisions,
  };
}
