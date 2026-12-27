import { activeDocumentsById, requireProjectId } from "./projectScope";
import { getDb } from "./db";
import { embed, decodeEmbedding } from "./embeddings";

export interface RetrievedDoc {
  id: number;
  source: string;
  source_id: string | null;
  author: string | null;
  ts: string | null;
  title: string | null;
  content: string;
  score: number;
  linked_jira_key: string | null;
  linked_jira_url: string | null;
}

/** Cosine similarity. Vectors from embed() are normalized, so this is a dot
 *  product, but we normalize defensively in case a raw vector sneaks in. */
export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** Brute-force vector search over one project's documents. */
export async function search(
  query: string,
  topK = 8,
  projectId?: number | null
): Promise<RetrievedDoc[]> {
  if (projectId == null) return [];
  const queryVec = await embed(query);
  return searchWithVector(queryVec, topK, projectId);
}

/**
 * Search using a precomputed query embedding. Loads document embeddings,
 * computes cosine similarity, returns the top K sorted by score.
 */
export function searchDocuments(
  queryEmbedding: number[],
  topK = 8,
  projectId?: number | null
): RetrievedDoc[] {
  return searchWithVector(queryEmbedding, topK, projectId);
}

export function searchWithVector(
  queryVec: number[],
  topK = 8,
  projectId?: number | null
): RetrievedDoc[] {
  if (projectId == null) return [];
  const db = getDb();

  // Phase 1 — rank on id + embedding ONLY. The full document content is never
  // loaded for rows that won't make the top K, so scan memory tracks vector
  // count, not total corpus bytes. decodeEmbedding reads the Float32 BLOB
  // (fast path) or a legacy JSON string.
  const candidates = db
    .prepare(
      `SELECT id, embedding FROM documents
       WHERE embedding IS NOT NULL AND project_id = ? AND quarantined_at IS NULL AND superseded_at IS NULL`
    )
    .all(projectId) as { id: number; embedding: unknown }[];

  const scored: { id: number; score: number }[] = [];
  for (const row of candidates) {
    const vec = decodeEmbedding(row.embedding);
    if (!vec) continue; // skip unreadable embeddings rather than crashing the scan
    scored.push({ id: row.id, score: cosineSimilarity(queryVec, vec) });
  }
  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, topK);
  if (!top.length) return [];

  // Phase 2 — fetch the full rows for the winners only, preserving score order.
  const rows = activeDocumentsById(db, requireProjectId(projectId), top.map(t => t.id));
  const byId = new Map(rows.map((r) => [r.id, r]));

  const out: RetrievedDoc[] = [];
  for (const { id, score } of top) {
    const row = byId.get(id);
    if (!row) continue;
    out.push({
      id: row.id,
      source: row.source,
      source_id: row.source_id,
      author: row.author,
      ts: row.ts,
      title: row.title,
      content: row.content,
      score,
      linked_jira_key: row.linked_jira_key ?? null,
      linked_jira_url: row.linked_jira_url ?? null,
    });
  }
  return out;
}

/**
 * Format retrieved docs into a context block for the LLM prompts. `notes`, keyed
 * by document id, injects a per-source annotation (e.g. a supersession warning)
 * directly above that source's content so the model sees it in context.
 */
export function formatChunks(
  docs: RetrievedDoc[],
  notes?: Map<number, string>
): string {
  return docs
    .map((d) => {
      const jira = d.linked_jira_key ? ` [linked Jira: ${d.linked_jira_key}]` : "";
      const header = `[${d.source_id ?? d.id}] (${d.title ?? "untitled"} — ${d.author ?? "unknown"}, ${d.ts ?? "n/a"})${jira}`;
      const note = notes?.get(d.id);
      return `${header}${note ? `\n${note}` : ""}\n${d.content}`;
    })
    .join("\n\n---\n\n");
}
