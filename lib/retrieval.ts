import {usingPostgres} from "./databaseMode";
import { cosineSimilarity } from "./vectorMath.mjs";
import type { RetrievalPool } from "./retrievalPool";
import { memoryDb } from "./workspaceDb";
import { requireProjectId } from "./projectScope";
import {retrievalPool} from "./workspaceDb";
import { embed } from "./embeddings";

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

export { cosineSimilarity };



/** Brute-force vector search over one project's documents. */
export async function search(
  query: string,
  topK = 8,
  projectId?: number | null
): Promise<RetrievedDoc[]> {
  if (projectId == null) return [];
  const queryVec = await embed(query);
  if (!usingPostgres() && process.env.TACIT_RETRIEVAL_WORKERS === "1") {

    return searchInPool(retrievalPool(), queryVec, topK, projectId);
  }
  return memoryDb().search(requireProjectId(projectId),queryVec,topK);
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
  const store=memoryDb();
  if(!("searchSync" in store)) throw Error("Synchronous search requires SQLite");
  return store.searchSync(requireProjectId(projectId),queryVec,topK);
}

export async function searchInPool(reader: RetrievalPool, vector: number[], limit: number, project: number) {
  const store=memoryDb();
  if(!("workerSearch" in store)) return store.search(requireProjectId(project),vector,limit);
  return store.workerSearch(requireProjectId(project),vector,limit,()=>reader.rank(vector,limit,project));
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
