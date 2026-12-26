import { env } from "@xenova/transformers";
import { embed } from "../lib/embeddings";
import { extractScrumTickets, findScrumDecisionMemory } from "../lib/agents/scrumDecisionMemory";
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
    // Separate counterfactual: the fixture now supplies a real link instead
    // of expecting a match based on similarity. Leave the baseline untouched.
    fixture.db.exec(`
      INSERT INTO documents(project_id,source,source_id,content) VALUES
        (100,'jira','PAY-4','Payment retries'),(100,'jira','PAY-7','Payment retry follow-up');
      INSERT INTO jira_ticket_links(project_id,ticket,related) VALUES(100,'PAY-4','PAY-7');
    `);
    const connected = rows.map(row => ({
      ...row, actual: findScrumDecisionMemory(fixture.db,100,extractScrumTickets(row.text))
        .map(match => match.entry.id),
    }));
    console.log("Exact + simulated Jira Relates link PAY-7 to PAY-4", JSON.stringify(score(connected),null,2));
  } finally {
    fixture.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

