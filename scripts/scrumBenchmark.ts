import type { Database } from "better-sqlite3";
import { scrumPrompt } from "../lib/agents/prompts";
import { extractScrumTickets, findScrumDecisionMemory } from "../lib/agents/scrumDecisionMemory";

interface Result {
  name: string;
  expected: number[];
  actual: number[];
}

export function score(rows: Result[]) {
  let hits = 0, returned = 0, relevant = 0;
  const errors = [];
  for (const row of rows) {
    const expected = new Set(row.expected);
    const actual = new Set(row.actual);
    const missed = [...expected].filter(id => !actual.has(id));
    const unexpected = [...actual].filter(id => !expected.has(id));
    hits += expected.size - missed.length;
    relevant += expected.size;
    returned += actual.size;
    if (missed.length || unexpected.length) errors.push({ name: row.name, missed, unexpected });
  }
  return { hits, returned, relevant, precision: returned ? hits / returned : null,
    recall: relevant ? hits / relevant : null, errors };
}

const cases = [
  { name: "exact", text: "PAY-4 payment retry limits are ready.", expected: [11] },
  { name: "repeated", text: "pay-4 and PAY-4 both refer to payment retries.", expected: [11] },
  { name: "multiple", text: "PAY-4 payment retries and OPS-8 logging redaction shipped.", expected: [11, 12] },
  { name: "longer key", text: "PAY-40 invoice export ships tomorrow.", expected: [13] },
  { name: "other project", text: "TEAM-2 changed the dashboard layout.", expected: [] },
  { name: "quarantined", text: "OLD-1 updated the release calendar.", expected: [] },
  { name: "irrelevant", text: "WEB-9 fixed the navigation menu.", expected: [] },
  { name: "different retry policy", text: "MAIL-2 needs the retry limit for failed payment reminder emails.", expected: [] },
  { name: "related ticket", text: "PAY-7 needs the retry limit for failed payments.", expected: [11] },
];

// Only call with a fresh disposable fixture.
export function baseline(db: Database) {
  db.exec(`
    INSERT INTO projects (id, team_id, name) VALUES (100,1,'Payments'),(101,1,'Sibling');
    INSERT INTO documents (id,project_id,source,source_id,content,quarantined_at)
      VALUES (90,100,'jira','OLD-1','Release calendar','2026-01-01');
    INSERT INTO decisions (id,project_id,title,decision,source_ids,source_document_id) VALUES
      (11,100,'Retries','Limit failed payment retries to three attempts.','["PAY-4"]',NULL),
      (12,100,'Logs','Redact personal data from application logs.','["OPS-8"]',NULL),
      (13,100,'Invoices','Export invoices in CSV format.','["PAY-40"]',NULL),
      (14,101,'Dashboard','Change the dashboard layout.','["TEAM-2","PAY-4"]',NULL),
      (15,100,'Calendar','Update the release calendar.','["OLD-1"]',90);
  `);
  return cases.map(c => ({ ...c, actual: findScrumDecisionMemory(db, 100,
    extractScrumTickets(c.text)).map(match => match.entry.id) }));
}

export function latencyStats(samples: number[]) {
  if (!samples.length) throw new Error("No timings");
  const sorted = [...samples].sort((a,b) => a-b);
  const n = sorted.length;
  return {
    medianMs: (sorted[Math.floor((n-1)/2)] + sorted[Math.floor(n/2)]) / 2,
    p95Ms: sorted[Math.ceil(n * 0.95) - 1],
  };
}

// One JSON ticket reference per decision. The two excluded rows are newer
// than every eligible hit, so an isolation mistake changes the first page.
export function seedScale(db: Database, size: number) {
  if (!Number.isSafeInteger(size) || size < 11 || db.prepare("SELECT 1 FROM decisions LIMIT 1").get())
    throw new Error("Expected an empty fixture and at least 11 relationships");
  const insert = db.prepare(`INSERT INTO decisions
    (id,project_id,title,decision,ts,source_ids,source_document_id)
    VALUES (?,?,?,?,'2026-01-01',?,?)`);
  db.transaction(() => {
    db.exec(`INSERT INTO projects (id,team_id,name) VALUES (100,1,'Payments'),(101,1,'Sibling');
      INSERT INTO documents (id,project_id,source,source_id,content,quarantined_at)
      VALUES (90,100,'jira','PAY-4','Excluded','2026-01-01')`);
    for (let id = 1; id <= size; id++) {
      const key = id <= 10 ? "PAY-4" : "PAY-" + (id+29);
      insert.run(id, id === 9 ? 101 : 100, "Decision " + id,
        "Keep the retry policy for " + key + " unchanged until the next release.",
        JSON.stringify([key]), id === 10 ? 90 : null);
    }
  })();
}

export function checkLookup(key: "PAY-4" | "MISS-1", matches: ReturnType<typeof findScrumDecisionMemory>) {
  const expected = key === "PAY-4" ? [8,7,6,5,4,3,2,1] : [];
  if (matches.length !== expected.length || matches.some(({entry,ticketKeys},i) =>
    entry.id !== expected[i] || ticketKeys.length !== 1 || ticketKeys[0] !== key))
    throw new Error("Unexpected retrieval IDs, order or ticket for " + key);
  const input = {transcript:key, transcriptName:"fixture", tickets:[{key,text:"Fixture"}]};
  const bytes = (savedDecisions: typeof matches) =>
    Buffer.byteLength(scrumPrompt({...input,savedDecisions}));
  return { returned: matches.length, promptBytes: bytes(matches) - bytes([]) };
}


