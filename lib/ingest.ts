import fs from "fs";
import path from "path";
import { createHash } from "node:crypto";
import type { DocumentRow } from "./db";
import { embed, encodeEmbedding } from "./embeddings";
import { generateJSON } from "./llm";
import { extractionPrompt } from "./prompts";

import {decisionDb,memoryDb} from "./workspaceDb";
import {requireProjectId,type ProjectId} from "./projectScope";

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

/** Add missing demo examples to this project without replacing its history. */
export async function runIngest(project:ProjectId) {
  requireProjectId(project);
  const prepared=[];
  for(const doc of loadSeed().documents){
    const embedding=encodeEmbedding(await embed(doc.title+"\n"+doc.content));
    prepared.push({...doc,embedding});
  }
  return {documents:await memoryDb().seed(project,prepared),interviews:0};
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


type ExtractionDocument = Pick<DocumentRow, "id" | "source" | "source_id" | "ts" | "content">;

// Share only unfinished model work. Every caller still verifies eligibility
// and deduplicates inside its own transaction before saving.
const pending = new Map<string, Promise<unknown>>();

/** Add discoveries and leave existing decision rows and their reviews intact. */
export async function runExtractForProject(
  projectId: number,
  /** The shared sample brings its own answers, so making it needs no model. */
  read: (doc: ExtractionDocument) => Promise<unknown> = doc => generateJSON(extractionPrompt(doc.content))
): Promise<{ decisions: number; failed: number; skipped: number }> {
  const project=requireProjectId(projectId);
  const store=decisionDb();
  const docs = await memoryDb().extraction(project);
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
      if (await store.processed(project,sourceKey,hash)) {
        counts.skipped++;
        return;
      }
      const key = JSON.stringify([projectId, doc.id, sourceKey, hash]);
      let request = pending.get(key);
      if (!request) {
        calls++;
        request = read(doc).finally(() => pending.delete(key));
        pending.set(key, request);
      }
      const extracted = parseExtractedDecision(await request);
      counts[await store.extract(project,doc,sourceRef,sourceKey,hash,extracted)]++;
    } catch (e) {
      counts.failed++;
      console.error(`Decision extraction failed for project ${projectId}, document ${doc.id}:`, e);
    }
  }
  // Share the iterator so each worker takes the next available document.
  // Model calls overlap, while the store still rechecks each source.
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
  const sample=await runIngest(requireProjectId(projectId));
  const ext = await runExtractForProject(projectId);
  return {
    documents: sample.documents,
    interviews: 0,
    decisions: ext.decisions,
  };
}
