import { createHash } from "node:crypto";

const clean = (value: unknown) => typeof value === "string" ? value.trim() : "";

function pairs(value: unknown, first: string, second: string) {
  if (!Array.isArray(value)) return [];
  return value.filter(item => clean(item?.[first])).map(item => ({
    [first]: clean(item[first]), [second]: clean(item[second]),
  }));
}

export function proposalPayloads(
  transcript: { name: string; text: string }, keys: string[], suggestions: unknown) {
  if (!Array.isArray(suggestions) || !suggestions.length) return [];
  const proposals=[];
  for (const d of suggestions) {
    const title = clean(d?.title), decision = clean(d?.decision);
    if (!title || !decision) continue;
    const mentioned = new Set(Array.isArray(d.ticketKeys)
      ? d.ticketKeys.map((key: unknown) => clean(key).toUpperCase()) : []);
    const sources = keys.filter(key => mentioned.has(key));
    if (!sources.length) sources.push(transcript.name);
    const payload = JSON.stringify({
      title, decision, sources, reasoning: clean(d.reasoning),
      outcome: ["active","killed","succeeded","failed","unknown"].includes(d.outcome) ? d.outcome : "unknown",
      alternatives: pairs(d.alternatives, "option", "why_rejected"),
      people: pairs(d.people, "name", "role_in_decision"),
    });
    const fingerprint = createHash("sha256").update(JSON.stringify([
      transcript.name, transcript.text, title, decision,
    ])).digest("hex");
    proposals.push({title,payload,fingerprint});
  }
  return proposals;
}
