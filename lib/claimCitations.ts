/** A direct version edge with two distinct, eligible saved document snapshots. */
export interface CitationPair {
  original: string;
  current: string;
  reason: string;
  originalText: string;
  currentText: string;
}

function normalize(text: string) {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  // Accept simple English singular/plural differences such as write/writes.
  return " " + words.map(w => /^[a-z]{4,}[a-hj-rtv-z]s$/.test(w) ? w.slice(0,-1) : w).join(" ") + " ";
}

// Narrow repair for an explicit recorded rationale. Similarity alone cannot
// prove attribution. Preserve unrelated history and never invent a source ID.
function checkSentence(sentence: string, pairs: CitationPair[]) {
  const refs = [...sentence.matchAll(/\[([^\]\n]+)\]/g)];
  if (refs.length > 1) return sentence;
  if (!refs.length && !/decision history/i.test(sentence)) return sentence;
  const [token, id] = refs[0] ?? ["", "DECISION HISTORY"];
  const claim = normalize(sentence.replace(token, ""));
  if (/\b(no|not|never|without|neither|nor|isn|wasn|didn|doesn|couldn)\b/i.test(claim)) return sentence;
  const matches = pairs.filter(p => (p.original === id || id === "DECISION HISTORY") && claim.includes(p.reason));
  if (!matches.length) return sentence;
  if (!/\b(because|due to|reason|why|change|changed|replaced|superseded|to handle|to address|shift was driven by|prompted)\b/i.test(claim)) return sentence;
  const [pair] = matches;
  if (matches.length !== 1 || !pair.currentText.includes(pair.reason) ||
      pair.originalText.includes(pair.reason)) return sentence;
  if (!token) return sentence.replace(/([.!?]?\s*)$/, (_, end) => " ["+pair.current+"]"+end);
  if (id === "DECISION HISTORY") return sentence.replace(token, () => "["+pair.current+"]");
  const historical = /\b(original(?:ly)?|previous(?:ly)?|formerly|used to|initial(?:ly)?|once planned)\b/i.test(claim);
  const words = claim.trim().split(" ");
  const mentionsOld = words.some((_, i) => {
    if (i < 2) return false;
    const phrase = " " + words.slice(i-2,i+1).join(" ") + " ";
    return pair.originalText.includes(phrase) && !pair.currentText.includes(phrase);
  });
  const citation = historical || mentionsOld ? "["+id+", "+pair.current+"]" : "["+pair.current+"]";
  return sentence.replace(token, () => citation);
}

export async function* citeClaims(chunks: AsyncIterable<string>, links: CitationPair[], sourceIds?: string[]) {
  const known = new Set(sourceIds ?? links.flatMap(p => [p.original,p.current]));
  function validate(text: string) {
    return checkSentence(text,pairs).replace(/\[([^\]\n]+)\]/g, (token, id: string) => {
      if (known.has(id) || id.split(",").every(key => known.has(key.trim()))) return token;
      return "(source unverified)";
    });
  }
  const pairs = links.filter(p => p.original !== p.current &&
    !/[\[\],\r\n]/.test(p.original+p.current) && normalize(p.reason).trim().split(" ").length >= 2)
    .map(p => ({...p, reason:normalize(p.reason), originalText:normalize(p.originalText),
      currentText:normalize(p.currentText)}));

  // Keep incomplete citations together across provider chunks. Completed
  // sentences can be persisted immediately, without a second model call.
  let pending = "";
  try {
    for await (const chunk of chunks) {
      pending += chunk;
      const parts = pending.split(/(?<=[.!?])(?=\s)|(?<=\n)/);
      pending = parts.pop()!;
      for (const part of parts) yield validate(part);
    }
  } catch (error) {
    if (pending) yield validate(pending);
    throw error;
  }
  if (pending) yield validate(pending);
}
