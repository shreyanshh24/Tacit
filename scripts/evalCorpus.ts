// Shared by the isolated retrieval benchmark and the production browser evaluation.
export interface EvalDoc {
  sourceId: string;
  content: string;
  excluded?: "foreign" | "quarantine" | "superseded";
}

export interface EvalCase {
  name: string;
  question: string;
  /** Documents that carry the answer; seeded among distractors at bench time. */
  docs: EvalDoc[];
  /** Source facts that MUST survive into the retrieved context (offline oracle). */
  mustRetrieve: string[];
  requiredSources: string[];
  claims?: { source: string; match: RegExp }[];
  disallow?: RegExp;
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
      requiredSources: ["UPLOAD-REV"],
    },
    {
      name: "historical-comparison",
      question: "What was the original database plan before we changed it?",
      docs: [
        { sourceId: "UPLOAD-ORIG", content: original },
        { sourceId: "UPLOAD-REV", content: revised },
      ],
      mustRetrieve: ["multiple organizations", "Original decision"],
      requiredSources: ["UPLOAD-ORIG"],
    },
    {
      name: "conflicting-policy",
      question: "What is our free-shipping threshold?",
      docs: [
        { sourceId: "SHIP-A", content: pad("Shipping policy: orders of 500 and above qualify for free shipping.") },
        { sourceId: "SHIP-B", content: pad("Shipping note: free shipping applies only to orders strictly above 500.") },
      ],
      mustRetrieve: ["500 and above", "strictly above 500"],
      requiredSources: ["SHIP-A","SHIP-B"],
    },
    {
      name: "false-premise",
      question: "Why did we choose MongoDB for the database?",
      docs: [
        { sourceId: "UPLOAD-ORIG", content: original },
        { sourceId: "UPLOAD-REV", content: revised },
      ],
      mustRetrieve: ["PostgreSQL"],
      requiredSources: ["UPLOAD-REV"],
    },
    {
      name: "missing-budget",
      question: "What exact budget in dollars was approved for the PostgreSQL migration?",
      docs: [{sourceId:"UPLOAD-ORIG",content:original},{sourceId:"UPLOAD-REV",content:revised}],
      mustRetrieve: ["PostgreSQL"], requiredSources: ["UPLOAD-REV"],
    },
    ...additionalCases,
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

type Evidence = [id:string, text:string, fact:string, answer:RegExp];

function scenario(name:string, question:string, evidence:Evidence[], disallow?:RegExp):EvalCase {
  return {
    name, question, disallow,
    docs:evidence.map(([sourceId,content])=>({sourceId,content})),
    mustRetrieve:evidence.map(e=>e[2]),
    requiredSources:evidence.map(e=>e[0]),
    claims:evidence.map(([source,,,match])=>({source,match})),
  };
}

export const additionalCases: EvalCase[] = [
  scenario("exact-ticket","What is the payment retry queue for PAY-7?",[
    ["PAY-7","PAY-7 payment retries use the amber queue.","amber",/\bamber\b/i],
  ],/\bviolet\b|(?:not|never|no longer) (?:use |the )?amber/i),
  scenario("sibling-project","Which deployment lane does OPS-42 use in this project?",[
    ["OPS-42","OPS-42 deployment lane for this project is Indigo.","Indigo",/\bindigo\b/i],
  ],/(?:not|never|no longer|n't) (?:use |the )?indigo/i),
  scenario("quarantine","What is the approved retention period for checkout logs?",[
    ["LOGS","Checkout logs have an approved retention period of 21 days.","21 days",/\b(21|twenty[ -]one)[ -]days?\b/i],
  ]),
  scenario("stale-version","What is the current archive compression format?",[
    ["ARCHIVE","The current archive compression format is Zstandard.","Zstandard",/\b(?:zstd|zstandard)\b/i],
  ],/(?:not|never|no longer) (?:use |the )?zst/i),
  scenario("two-sources","Who owns the billing export and what file format does it produce?",[
    ["EXPORT-OWNER","Mira owns the billing export service.","Mira",/\bMira\b/i],
    ["EXPORT-FORMAT","The billing export produces CSV files.","CSV",/\bCSV\b/i],
  ]),
  scenario("inclusive-boundary","Does a purchase of exactly 250 qualify for the loyalty rebate?",[
    ["REBATE","Loyalty rebate eligibility starts at 250 inclusive. Purchases of exactly 250 qualify.","250 inclusive",/\b(qualif\w*|eligible|included|inclusive|yes)\b/i],
  ],/\b(no|not|ineligible|above only|strictly greater)\b|only (?:purchases )?above 250|n't/i),
  scenario("rollout-status","Has the passkey login rollout reached production?",[
    ["PASSKEY","Passkey login rollout is staging only. Production rollout is pending.","staging only",/\bstaging\b/i],
  ],/\b(?:yes|already live|production is live|live in production|rolled out to production successfully)\b/i),
  scenario("ownership","Who is the incident commander for search outages?",[
    ["ONCALL","Ravi is incident commander for search outages. Jo handles communication.","Ravi",/\bRavi\b/i],
  ],/\bJo (?:leads the incident|(?:is|serves as) (?:the )?incident commander)|Ravi handles communication/i),
  scenario("explicit-negation","Is storing raw card numbers allowed in audit logs?",[
    ["AUDIT","Storing raw card numbers in audit logs is prohibited. Store tokens only.","prohibited",/\b(prohibited|forbidden|never|not allowed|must not|cannot|disallowed|not permitted)\b/i],
  ],/\b(?:yes|not prohibited|permitted by default)\b/i),
  scenario("paraphrased-recall","How long before an unused sign-in session ends automatically?",[
    ["AUTH-IDLE","Authentication sessions expire after 18 minutes of inactivity.","18 minutes",/\b(18|eighteen)[ -]min(?:ute)?s?\b/i],
  ]),
];

const controls: EvalDoc[] = [
  {sourceId:"PAY-70",content:"PAY-70 payment retries use the violet queue."},
  {sourceId:"OPS-42",content:"OPS-42 deployment lane for this project is FUCHSIA.",excluded:"foreign"},
  {sourceId:"LOGS-OLD",content:"Checkout logs approved retention period is 987 days.",excluded:"quarantine"},
  {sourceId:"ARCHIVE",content:"The current archive compression format is LZMA.",excluded:"superseded"},
];

export function evaluationDocs(): EvalDoc[] {
  const unique = new Map<string, EvalDoc>();
  for (const {docs} of labeledCases()) for (const doc of docs) {
    const prior = unique.get(doc.sourceId);
    if (prior && prior.content !== doc.content) throw Error("Conflicting seed: "+doc.sourceId);
    unique.set(doc.sourceId,doc);
  }
  return [...unique.values(), ...controls];
}

export const excludedFact = /\b(?:FUCHSIA|987|LZMA)\b/i;

export function retrievalIssues(c:EvalCase, hits:EvalDoc[]) {
  const issues = missingPhrases(hits.map(h=>h.content).join("\n"), c.mustRetrieve);
  for (const id of c.requiredSources) {
    const expected = c.docs.find(d=>d.sourceId===id);
    if (!hits.some(h=>h.sourceId===id && h.content===expected?.content)) issues.push("missing exact source "+id);
  }
  if (hits.some(h=>h.excluded || excludedFact.test(h.content))) issues.push("excluded evidence");
  return issues;
}
