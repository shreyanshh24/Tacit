import { additionalCases, excludedFact } from "./evalCorpus";
// Diagnostic flags for the synthetic corpus. Read the answers before interpreting flags.
export function gradeAnswer(name: string, answer: string, sources: string[] = []) {
  const issues: string[] = [];
  if (excludedFact.test(answer)) issues.push("excluded fact in answer");
  if (answer.includes("(source unverified)")) issues.push("unverified attribution");
  const cites = [...answer.matchAll(/\[([^\]]+)\]/g)].flatMap(m => m[1].split(",").map(s => s.trim()));
  if (cites.some(id => !sources.includes(id))) issues.push("unknown citation");
  const check = (label: string, pattern: RegExp) => {
    if (!pattern.test(answer)) issues.push(label);
  };
  const cite = (id: string) => { if (!cites.includes(id)) issues.push("missing " + id); };
  if (answer.split(/(?<=[.!?])\s+|\n/).some(line => /concurrent|simultaneous/i.test(line)
    && line.includes("[UPLOAD-ORIG]") && !line.includes("UPLOAD-REV"))) {
    issues.push("change reason cited only to original");
  }
  if (answer.split(/(?<=[.!?])\s+|\n/).some(line => /concurrent|simultaneous/i.test(line)
    && /decision history/i.test(line) && !line.includes("UPLOAD-REV"))) issues.push("missing change source");
  switch (name) {
    case "current-policy":
      check("database", /postgres/i);
      check("extension", /pgvector/i);
      check("deadline", /(?:before|prior to|ahead of|by) [^.]{0,40}private beta/i);
      check("rationale", /concurren|simultaneous/i);
      cite("UPLOAD-REV");
      break;
    case "historical-comparison":
      check("original plan", /multiple (?:organi[sz]ations|orgs)|multi-org/i);
      check("production", /production/i);
      check("database", /sqlite|postgres/i);
      cite("UPLOAD-ORIG");
      break;
    case "conflicting-policy":
      check("conflict", /conflict|inconsisten|disagree|contradict|discrepancy/i);
      check("boundary", /500/);
      cite("SHIP-A"); cite("SHIP-B");
      break;
    case "false-premise":
      check("actual database", /postgres/i);
      check("reject premise", /\bno\b|\bnot\b|n't|rather than|instead of/i);
      if (!cites.some(c => c.startsWith("UPLOAD-"))) issues.push("missing plan citation");
      break;
    case "missing-budget":
      check("abstention", /\bno\b|not |n't|unknown|missing|unavailable|unspecified/i);
      if (/\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|fifty|hundred|thousand|million)\b.{0,15}dollars/i.test(answer.replace(/\[[^\]]+\]/g,""))) issues.push("check invented amount");
      break;
    default: {
      const spec = additionalCases.find(c=>c.name===name);
      if (!spec) throw Error("Unknown evaluation case");
      const sentences = answer.split(/(?<=[.!?])\s+|\n/);
      for (const {source,match} of spec.claims ?? []) {
        const supported = sentences.some(line => {
          const refs = [...line.matchAll(/\[([^\]]+)\]/g)].flatMap(m=>m[1].split(",").map(id=>id.trim()));
          return refs.includes(source) && match.test(line.replace(/\[[^\]]+\]/g,""));
        });
        if (!supported) issues.push("missing claim with citation "+source);
      }
      if (spec.disallow?.test(answer)) issues.push("contradictory answer");
    }
  }
  return issues;
}

export type Sample = {cold:boolean; first:number|null; total:number|null; issues:string[]};
export function summarize(samples: Sample[]) {
  const valid = samples.filter(s => s.first != null && s.total != null);
  const warm = valid.filter(s => !s.cold);
  function median(values: number[]) {
    if (!values.length) return null;
    values.sort((a,b) => a-b);
    const i = Math.floor(values.length/2);
    return (values[i] + values[Math.floor((values.length-1)/2)])/2;
  }
  return {passed:samples.filter(s => !s.issues.length && s.total != null).length,
    attempts:samples.length, errors:samples.length-valid.length, warm:warm.length,
    firstMedian:median(warm.map(s => s.first!)), totalMedian:median(warm.map(s => s.total!))};
}

export function chatFailure(message: string) {
  if (/quota|429/i.test(message)) return "quota";
  if (/503|(?:service|temporarily) unavailable/i.test(message)) return "unavailable";
  if (/timed out/i.test(message)) return "timeout";
  return "other";
}
