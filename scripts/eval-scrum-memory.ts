import { env } from "@xenova/transformers";
import { embed } from "../lib/embeddings";
import { findScrumDecisionMemory } from "../lib/agents/scrumDecisionMemory";
import { openSqliteFixture } from "../tests/sqliteFixture";
import { baseline, score } from "./scrumBenchmark";

async function main() {
  env.allowRemoteModels = false;
  const fixture = openSqliteFixture();
  try {
    const rows = baseline(fixture.db);
    console.log("Exact Jira keys", JSON.stringify(score(rows), null, 2));
    // Enumerate the tiny fixture's full key set before ranking by meaning alone.
    const pool = findScrumDecisionMemory(fixture.db, 100, ["PAY-4", "OPS-8", "PAY-40", "TEAM-2", "OLD-1"]);
    const candidates = [];
    for (const { entry } of pool) {
      candidates.push({ id: entry.id, vector: await embed(entry.decision) });
    }
    const semantic = [];
    for (const row of rows) {
      const query = await embed(row.text);
      const actual = candidates.filter(({ vector }) =>
        vector.reduce((sum, value, i) => sum + value * query[i], 0) >= 0.4
      ).map(candidate => candidate.id);
      semantic.push({ ...row, actual });
    }
    console.log("MiniLM cosine >= 0.4", JSON.stringify(score(semantic), null, 2));
    const combined = semantic.map((row, i) => ({
      ...row, actual: [...new Set([...rows[i].actual, ...row.actual])],
    }));
    console.log("Exact or MiniLM", JSON.stringify(score(combined), null, 2));
  } finally {
    fixture.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

