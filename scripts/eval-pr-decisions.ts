import { readFileSync } from "node:fs";
import { env } from "@xenova/transformers";
import { embed } from "../lib/embeddings";
import { diffQueries, rankDecisions, MIN_SCORE, MAX_SIMILAR } from "../lib/agents/prDecisions";
import { cases, decisions } from "./prDecisionCorpus";

// Real pull requests hide one relevant line among many. Bury each case in unrelated UI code.
const filler = readFileSync("components/agentUi.tsx", "utf8").split(/\r?\n/).slice(20, 110).map(l => "+" + l);
function buried(diff: string) {
  const lines = diff.trimEnd().split("\n");
  return [...lines.slice(0, 4), ...filler.slice(0, 45), ...lines.slice(4), ...filler.slice(45)].join("\n");
}

async function main() {
  env.allowRemoteModels = false;
  await report("Small diffs", diff => diff);
  await report("Same changes buried in 90 unrelated lines", buried);
}

async function report(name: string, shape: (diff: string) => string) {
  console.log("\n" + name);
  const rows: ((typeof cases)[number] & { ranked: { id: number; score: number }[] })[] = [];
  for (const c of cases) rows.push({ ...c, ranked: await rankDecisions(decisions, diffQueries(c.title, shape(c.diff)), embed) });
  for (const r of rows) {
    const at = r.ranked.findIndex(x => x.id === r.expected[0]);
    console.log(r.title.padEnd(32), r.expected.length
      ? `rank ${at + 1} score ${r.ranked[at].score.toFixed(3)}` : `unrelated, top score ${r.ranked[0].score.toFixed(3)}`);
  }
  const related = rows.filter(r => r.expected.length), unrelated = rows.filter(r => !r.expected.length);
  for (const k of [1, MAX_SIMILAR]) for (const min of [0.2, 0.25, 0.3, 0.35]) {
    const pick = (r: typeof rows[number]) => r.ranked.filter(x => x.score >= min).slice(0, k);
    const found = related.filter(r => pick(r).some(x => x.id === r.expected[0])).length;
    const quiet = unrelated.filter(r => !pick(r).length).length;
    const nominated = rows.reduce((n, r) => n + pick(r).length, 0);
    console.log(`top ${k}, score >= ${min}: found ${found}/${related.length}, unrelated PRs left alone ${quiet}/${unrelated.length}, ${(nominated / rows.length).toFixed(1)} candidates per PR` +
      (k === MAX_SIMILAR && min === MIN_SCORE ? "  <- in use" : ""));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
