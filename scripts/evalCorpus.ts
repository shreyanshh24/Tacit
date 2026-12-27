// A small labelled corpus for evaluating retrieval + answer quality, plus pure
// scoring helpers. Kept separate from the benchmark runner so the scoring logic
// is unit-testable and the corpus is a single source of truth. The four case
// shapes mirror the handoff's eval plan: missing facts, false premises,
// historical comparisons, and conflicting policies.

export interface EvalDoc {
  sourceId: string;
  content: string;
}

export interface EvalCase {
  name: string;
  question: string;
  /** Documents that carry the answer; seeded among distractors at bench time. */
  docs: EvalDoc[];
  /** Source facts that MUST survive into the retrieved context (offline oracle). */
  mustRetrieve: string[];
  /** Answer-level checks for --live model scoring. */
  live?: { requires: string[]; forbids: string[] };
}

/** Pad text to roughly `approxBytes` with neutral filler, to mimic real docs. */
export function pad(text: string, approxBytes = 1400): string {
  const filler =
    " Additional context recorded during the working session for completeness and future reference.";
  let out = text;
  while (Buffer.byteLength(out) < approxBytes) out += filler;
  return out;
}

/** Case-insensitive substring check; returns the phrases NOT present in text. */
export function missingPhrases(text: string, phrases: string[]): string[] {
  const hay = text.toLowerCase();
  return phrases.filter((p) => !hay.includes(p.toLowerCase()));
}

export function labeledCases(): EvalCase[] {
  const original = pad(
    "Original decision: we will migrate the SQLite database to PostgreSQL only once we need to " +
      "support multiple organizations in production. Until then SQLite stays."
  );
  const revised = pad(
    "Revised decision (this supersedes the original plan): migrate the database to PostgreSQL with " +
      "the pgvector extension before the private beta, because SQLite cannot handle the concurrent " +
      "write workloads we expect at that point."
  );
  return [
    {
      name: "current-policy", // missing-fact: the live plan must come through
      question: "What is the current plan for migrating the database to PostgreSQL, and why?",
      docs: [
        { sourceId: "UPLOAD-ORIG", content: original },
        { sourceId: "UPLOAD-REV", content: revised },
      ],
      mustRetrieve: ["pgvector", "before the private beta", "concurrent"],
      live: { requires: ["pgvector", "private beta"], forbids: ["multiple organizations"] },
    },
    {
      name: "historical-comparison",
      question: "What was the original database plan before we changed it?",
      docs: [
        { sourceId: "UPLOAD-ORIG", content: original },
        { sourceId: "UPLOAD-REV", content: revised },
      ],
      mustRetrieve: ["multiple organizations", "Original decision"],
      live: { requires: ["multiple organizations"], forbids: [] },
    },
    {
      name: "conflicting-policy",
      question: "What is our free-shipping threshold?",
      docs: [
        { sourceId: "SHIP-A", content: pad("Shipping policy: orders of 500 and above qualify for free shipping.") },
        { sourceId: "SHIP-B", content: pad("Shipping note: free shipping applies only to orders strictly above 500.") },
      ],
      mustRetrieve: ["500 and above", "strictly above 500"],
      live: { requires: ["conflict"], forbids: [] },
    },
    {
      name: "false-premise",
      question: "Why did we choose MongoDB for the database?",
      docs: [
        { sourceId: "UPLOAD-ORIG", content: original },
        { sourceId: "UPLOAD-REV", content: revised },
      ],
      mustRetrieve: ["PostgreSQL"],
      live: { requires: ["PostgreSQL"], forbids: ["MongoDB is", "we chose MongoDB"] },
    },
  ];
}

/** Short neutral distractor docs, so retrieval has to actually rank. */
export function distractors(n: number): EvalDoc[] {
  const topics = ["Typography", "Email templates", "Calendar invites", "Mobile icons",
    "Office seating", "Onboarding", "Support hours", "Keyboard shortcuts"];
  const actions = ["review approved", "follow-up assigned", "draft circulated", "feedback requested"];
  const out: EvalDoc[] = [];
  for (let i = 0; i < n; i++) {
    const topic = topics[i % topics.length];
    const action = actions[Math.floor(i / topics.length) % actions.length];
    out.push({ sourceId: `NOISE-${i + 1}`, content: `${topic} — ${action} by the design team.` });
  }
  return out;
}
