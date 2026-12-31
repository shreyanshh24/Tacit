// Try the decision check on made-up decisions and diffs. It calls your configured
// model but opens no database, reads no repository and posts nothing.
//   npx tsx scripts/demo-decision-check.ts        list the sample pull requests
//   npx tsx scripts/demo-decision-check.ts 1      review one of them
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });

async function main() {
  const { cases, decisions } = await import("./prDecisionCorpus");
  const sample = cases[Number(process.argv[2]) - 1];
  if (!sample) {
    cases.forEach((c, i) => console.log(`${String(i + 1).padStart(2)}  ${c.title}${c.expected.length ? "" : "  (unrelated)"}`));
    console.log("\nPass a number to review one.");
    return;
  }
  const { diffQueries, rankDecisions, MAX_SIMILAR, MIN_SCORE } = await import("../lib/agents/prDecisions");
  const { embed } = await import("../lib/embeddings");
  const { reviewDiff } = await import("../lib/agents/prQuality");
  console.log(sample.diff);
  const found = (await rankDecisions(decisions, diffQueries(sample.title, sample.diff), embed))
    .filter(r => r.score >= MIN_SCORE).slice(0, MAX_SIMILAR);
  const saved = found.map(r => {
    const d = decisions.find(x => x.id === r.id)!;
    console.log(`Possibly related: ${d.title} (${r.score.toFixed(2)})`);
    return { ticketKeys: [], entry: { id: d.id, href: "", title: d.title, decision: d.decision, outcome: null, savedAt: null } };
  });
  if (!saved.length) console.log("No related decisions found.");
  const local = process.env.AGENT_PROVIDER === "antigravity";
  console.log(`\nAsking ${local ? "Antigravity" : "Gemini"}…`);
  const review = await reviewDiff({ diff: sample.diff, saved, local });
  console.log("\nSummary: " + review.summary);
  if (!review.conflicts.length) console.log("No conflicts reported.");
  for (const c of review.conflicts) console.log(`CONFLICT with "${c.title}": ${c.explanation}`);
}
main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
