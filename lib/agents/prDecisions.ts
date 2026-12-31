// Finds saved decisions a pull request may touch when it names no ticket.
// Similarity only nominates candidates. The reviewer decides whether one applies.
export interface DecisionText { id: number; title: string | null; decision: string }
type Embed = (text: string) => Promise<number[]>;

// Measured by scripts/eval-pr-decisions.ts. Change them only with that output.
export const MIN_SCORE = 0.25;
export const MAX_SIMILAR = 4;
// Small windows keep one conflicting line visible inside a large file change.
const WINDOW_CHARS = 200;

/** Turn identifiers into words: maxRetries -> max retries, retry_count -> retry count. */
function words(text: string) {
  return text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[^\p{L}\p{N}.%]+/gu, " ").replace(/\s+/g, " ").trim();
}

/** The title, then small windows over each file's path and changed lines. */
export function diffQueries(title: string, diff: string): string[] {
  const queries = [words(title)];
  for (const file of diff.split(/^(?=diff --git )/m)) {
    const path = /^diff --git a\/\S+ b\/(\S+)/.exec(file)?.[1];
    if (!path || /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/.test(path)) continue;
    let current = "";
    const flush = () => { if (current) queries.push(words(path) + " " + current); current = ""; };
    for (const line of file.split("\n")) {
      if (!/^[+-](?![+-]{2} )/.test(line)) continue;
      const text = words(line.slice(1)).slice(0, 1000);
      if (current && current.length + text.length >= WINDOW_CHARS) flush();
      if (text) current = (current + " " + text).trim();
    }
    flush();
  }
  return queries.filter(Boolean);
}

const vectors = new Map<string, number[]>();
async function cached(text: string, embed: Embed) {
  let vector = vectors.get(text);
  if (!vector) {
    vector = await embed(text);
    if (vectors.size >= 2000) vectors.delete(vectors.keys().next().value!);
    vectors.set(text, vector);
  }
  return vector;
}

/** Score each decision by its closest query. Vectors are normalized, so dot product is cosine. */
export async function rankDecisions(decisions: readonly DecisionText[], queries: readonly string[], embed: Embed) {
  if (!decisions.length || !queries.length) return [];
  const probes: number[][] = [];
  for (const q of queries) probes.push(await embed(q));
  const ranked = [];
  for (const d of decisions) {
    const vector = await cached(`${d.title ?? ""}. ${d.decision}`.slice(0, 1000), embed);
    const score = Math.max(...probes.map(p => p.reduce((sum, x, i) => sum + x * vector[i], 0)));
    if (Number.isFinite(score)) ranked.push({ id: d.id, score });
  }
  return ranked.sort((a, b) => b.score - a.score || a.id - b.id);
}
