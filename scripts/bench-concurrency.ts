import assert from "node:assert/strict";
import { RetrievalPool } from "../lib/retrievalPool";
import { measureHttpLoad } from "./httpLoad";
import { config } from "dotenv";
import { openSqliteFixture } from "../tests/sqliteFixture";
import { embed, encodeEmbedding } from "../lib/embeddings";
import { memoryPrompt } from "../lib/prompts";
import { latencyStats } from "./scrumBenchmark";
import { gradeAnswer } from "./chatQuality";
import { seedEvaluation } from "./evalSeed";
import { labeledCases, retrievalIssues, pad } from "./evalCorpus";

const ms = () => performance.now();

// Deterministic 384-dim vector. Vector VALUES don't affect scan cost (only
// dimension and row count do), so --synthetic yields valid concurrency/scan
// numbers without the MiniLM model — useful in CI or any offline environment.
// Completeness, which needs real semantic ranking, is skipped in that mode.
const SYNTHETIC = process.argv.includes("--synthetic");
function fakeVec(seed: string): number[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619); }
  const v: number[] = [];
  for (let i = 0; i < 384; i++) { h = Math.imul(h ^ (h >>> 13), 2246822519); v.push(((h >>> 0) / 2 ** 32) - 0.5); }
  return v;
}
const CONCURRENCY = [1, 5, 10];
// Overridable so the slow 10k scan can be sampled quickly in CI; defaults give
// a stable read for a real run.
const SIZES = (process.env.BENCH_SIZES?.split(",").map(Number) ?? [100, 1000, 10000]);
const ROUNDS = Number(process.env.BENCH_ROUNDS) || 20;

// Long, varied docs so the SELECT * scan loads realistic bytes (short synthetic
// distractors understate the per-query memory cost at the same row count).
const scanQuestion = "What is the current plan for migrating the database to PostgreSQL, and why?";
const longNotes = [
  { sourceId: "MIG-ORIG", content: pad("Original plan: migrate SQLite to PostgreSQL once we support multiple organizations in production.") },
  { sourceId: "MIG-REV", content: pad("Revised plan: migrate to PostgreSQL with pgvector before private beta; SQLite cannot handle concurrent workloads.") },
  ...Array.from({ length: 24 }, (_, i) => ({ sourceId: `WN-${i + 1}`, content: pad(`Working note ${i + 1}: routine status update with no decision content.`) })),
];

const vec = (text: string): Promise<number[]> => (SYNTHETIC ? Promise.resolve(fakeVec(text)) : embed(text));

async function embedAll(docs: { sourceId: string; content: string }[]) {
  const out: { sourceId: string; content: string; vector: number[] }[] = [];
  for (const d of docs) out.push({ ...d, vector: await vec(d.content) });
  return out;
}

async function main() {
  const qualityOnly = process.argv.includes("--quality-only");
  const live = process.argv.includes("--live");
  if (live) {
    config({ path: ".env.local", quiet: true });
    if (process.env.LLM_PROVIDER !== "gemini" || !process.env.GOOGLE_API_KEY)
      throw new Error("Live mode requires Gemini configuration");
  }

  const root = process.cwd();
  const { db, close } = openSqliteFixture();
  const pool = process.argv.includes("--workers") ? new RetrievalPool(db.name, root) : null;
  try {
    const { searchWithVector, searchInPool, formatChunks } = await import("../lib/retrieval");
    const { streamText } = await import("../lib/llm");
    db.exec("INSERT OR IGNORE INTO projects(id,team_id,name) VALUES(1,1,'Synthetic')");

    // ---- Concurrency: how the synchronous scan behaves under N callers. ----
    const records = qualityOnly ? [] : await embedAll(longNotes);
    const queryVec = qualityOnly ? [] : await vec(scanQuestion);
    const insert = db.prepare(
      "INSERT INTO documents(project_id,source,source_id,content,embedding) VALUES(1,'upload',?,?,?)"
    );
    console.log(pool ? "# concurrency: two worker threads" : "# concurrency: synchronous scan");
    for (const size of qualityOnly ? [] : SIZES) {
      db.exec("DELETE FROM documents");
      db.transaction(() => {
        for (let i = 0; i < size; i++) {
          const r = records[i < 2 ? i : 2 + ((i - 2) % (records.length - 2))];
          insert.run(`DOC-${i + 1}`, r.content, encodeEmbedding(r.vector));
        }
      })();
      const exact = () => searchWithVector(queryVec, 8, 1);
      const scan = pool ? () => searchInPool(pool, queryVec, 8, 1) : exact;
      const expected = exact();
      for (const hits of await Promise.all([scan(), scan()])) assert.deepEqual(hits, expected);
      for (const concurrency of CONCURRENCY) {
        const stats = await measureHttpLoad(scan, concurrency, ROUNDS);
        console.log(JSON.stringify({
          size, concurrency,
          scanP95Ms: +latencyStats(stats.scans).p95Ms.toFixed(1),
          requestP95Ms: +latencyStats(stats.requests).p95Ms.toFixed(1),
          allCallersP95Ms: +latencyStats(stats.rounds).p95Ms.toFixed(1),
          eventLoopDelayP95Ms: +stats.eventLoopDelayP95Ms.toFixed(1),
        }));
      }
    }

    // ---- Completeness: do the required source facts survive retrieval? ----
    if (SYNTHETIC) {
      console.log("# completeness skipped (--synthetic): needs real embeddings; run without --synthetic where the MiniLM model is cached");
      return;
    }
    console.log("# completeness: retrieval@8 over the labelled corpus (+distractors)");
    db.exec("DELETE FROM documents; INSERT OR IGNORE INTO projects(id,team_id,name) VALUES(2,1,'Sibling')");
    await seedEvaluation(db);
    let passed = 0;
    const cases = labeledCases();
    for (const c of cases) {
      const qv = await vec(c.question);
      const hits = pool ? await searchInPool(pool, qv, 8, 1) : searchWithVector(qv, 8, 1);
      assert.deepEqual(hits, searchWithVector(qv, 8, 1));
      const prompt = memoryPrompt(c.question, formatChunks(hits));
      const missing = retrievalIssues(c,hits.map(h=>({sourceId:h.source_id ?? "",content:h.content})));
      if (!missing.length) passed++;
      const result: Record<string, unknown> = {
        case: c.name, retrievalOk: missing.length === 0,
        missingFacts: missing, retrieved: hits.map((h) => h.source_id),
      };
      if (live) {
        const sent = ms();
        let answer = "";
        for await (const chunk of streamText(prompt, undefined, { timeoutMs: 30000 })) answer += chunk;
        result.live = {
          modelMs: Math.round(ms() - sent),
          issues: gradeAnswer(c.name,answer,hits.map(h=>h.source_id ?? "")),
        };
      }
      console.log(JSON.stringify(result));
    }
    console.log("Retrieval checks", passed, "/", cases.length);
    if (passed !== cases.length) process.exitCode = 1;
  } finally {
    await pool?.close();
    close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? `${e.name} ${e.message.slice(0, 160)}` : "Benchmark failed");
  process.exitCode = 1;
});
