import { measureHttpLoad } from "./httpLoad";
import { config } from "dotenv";
import { openSqliteFixture } from "../tests/sqliteFixture";
import { embed, encodeEmbedding } from "../lib/embeddings";
import { memoryPrompt } from "../lib/prompts";
import { latencyStats } from "./scrumBenchmark";
import { labeledCases, distractors, missingPhrases, pad } from "./evalCorpus";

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
  const live = process.argv.includes("--live");
  if (live) {
    config({ path: ".env.local", quiet: true });
    if (process.env.LLM_PROVIDER !== "gemini" || !process.env.GOOGLE_API_KEY)
      throw new Error("Live mode requires Gemini configuration");
  }

  const { db, close } = openSqliteFixture();
  try {
    const { searchWithVector, formatChunks } = await import("../lib/retrieval");
    const { streamText } = await import("../lib/llm");
    db.exec("INSERT OR IGNORE INTO projects(id,team_id,name) VALUES(1,1,'Synthetic')");

    // ---- Concurrency: how the synchronous scan behaves under N callers. ----
    const records = await embedAll(longNotes);
    const queryVec = await vec(scanQuestion);
    const insert = db.prepare(
      "INSERT INTO documents(project_id,source,source_id,content,embedding) VALUES(1,'upload',?,?,?)"
    );
    console.log("# concurrency: synchronous in-process scan under load");
    for (const size of SIZES) {
      db.exec("DELETE FROM documents");
      db.transaction(() => {
        for (let i = 0; i < size; i++) {
          const r = records[i < 2 ? i : 2 + ((i - 2) % (records.length - 2))];
          insert.run(`DOC-${i + 1}`, r.content, encodeEmbedding(r.vector));
        }
      })();
      const scan = () => searchWithVector(queryVec, 8, 1);
      scan(); // warm SQLite before the HTTP batches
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
    const noise = await embedAll(distractors(40));
    for (const c of labeledCases()) {
      db.exec("DELETE FROM documents");
      const caseDocs = await embedAll(c.docs);
      db.transaction(() => {
        for (const d of [...caseDocs, ...noise])
          insert.run(d.sourceId, d.content, encodeEmbedding(d.vector));
      })();
      const qv = await vec(c.question);
      const hits = searchWithVector(qv, 8, 1);
      const prompt = memoryPrompt(c.question, formatChunks(hits));
      const missing = missingPhrases(prompt, c.mustRetrieve);
      const result: Record<string, unknown> = {
        case: c.name, retrievalOk: missing.length === 0,
        missingFacts: missing, retrieved: hits.map((h) => h.source_id),
      };
      if (live && c.live) {
        const sent = ms();
        let answer = "";
        for await (const chunk of streamText(prompt, undefined, { timeoutMs: 30000 })) answer += chunk;
        result.live = {
          modelMs: Math.round(ms() - sent),
          missingRequired: missingPhrases(answer, c.live.requires),
          assertedForbidden: c.live.forbids.filter((f) => answer.toLowerCase().includes(f.toLowerCase())),
        };
      }
      console.log(JSON.stringify(result));
    }
  } finally {
    close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? `${e.name} ${e.message.slice(0, 160)}` : "Benchmark failed");
  process.exitCode = 1;
});
