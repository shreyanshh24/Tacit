import { preparePlan } from "@/lib/assumptionChanges";
// Shared capability handlers used by both the legacy per-surface routes and the
// unified /api/chat router. Each returns a HandlerResult describing what to send
// back to the client (a streamed LLM answer, structured cards, or static text).

import { search, formatChunks, type RetrievedDoc } from "./retrieval";
import { supersededSourceMap } from "./currentDecisions";
import { requireProjectId, activeDocuments, type ProjectId } from "./projectScope";
import { classifyTemporalIntent } from "./chatRouter";
import { memoryPrompt, foresightPrompt, assumptionsPrompt } from "./prompts";
import { generateJSON } from "./llm";
import { embed, encodeEmbedding } from "./embeddings";
import { getDb, DecisionRow, DocumentRow, ProjectRow } from "./db";
import { logActivity } from "./activity";
import { jiraIssueUrl } from "./jira";
import { getSession } from "./session";

export type Session = Awaited<ReturnType<typeof getSession>>;

export type ChatMode =
  | "memory"
  | "foresight"
  | "assumptions"
  | "decisions"
  | "capture"
  | "smalltalk";

export interface SourceMeta {
  document_id?: number;
  source_id: string | null;
  title: string | null;
  author: string | null;
  ts: string | null;
  source: string;
  content: string;
  score?: number;
  linked_jira_key: string | null;
  linked_jira_url: string | null;
  /** True when this source backs a decision that a newer version has replaced. */
  superseded?: boolean;
  /** The id of the current decision that supersedes this source, when superseded. */
  current_decision_id?: number;
  current_decision_ids?: number[];
}

export interface HandlerResult {
  mode: ChatMode;
  sources?: SourceMeta[];
  cards?: { type: "assumptions" | "decisions"; items: unknown[] };
  /** If set, stream this prompt through the LLM as the assistant reply. */
  prompt?: string;
  system?: string;
  /** If set, emit this text verbatim as the assistant reply (no LLM call). */
  staticText?: string;
}

function mapSources(
  docs: Awaited<ReturnType<typeof search>>,
  superseded?: ReturnType<typeof supersededSourceMap>
): SourceMeta[] {
  return docs.map((d) => {
    const stale = superseded?.get(d.id);
    const ids = stale?.flatMap(s => s.currentDecisionId == null ? [] : [s.currentDecisionId]) ?? [];
    return {
      document_id: d.id,
      source_id: d.source_id,
      title: d.title,
      author: d.author,
      ts: d.ts,
      source: d.source,
      content: d.content,
      score: typeof d.score === "number" ? Number(d.score.toFixed(4)) : undefined,
      linked_jira_key: d.linked_jira_key,
      linked_jira_url: d.linked_jira_url,
      ...(stale
        ? { superseded: true, current_decision_ids: ids, current_decision_id: ids.length === 1 ? ids[0] : undefined }
        : {}),
    };
  });
}

function toRetrieved(row: DocumentRow): RetrievedDoc {
  return {
    id: row.id,
    source: row.source,
    source_id: row.source_id,
    author: row.author,
    ts: row.ts,
    title: row.title,
    content: row.content,
    score: 1,
    linked_jira_key: row.linked_jira_key ?? null,
    linked_jira_url: row.linked_jira_url ?? null,
  };
}

/**
 * When a question names ticket keys (e.g. CRM360-22), guarantee those exact
 * tickets — and documents that mention them (standups, docs) — are in context,
 * regardless of embedding rank. Makes "is X resolved?" / "what happened to X?"
 * reliable.
 */
function keyBoostDocs(question: string, projectId: ProjectId): RetrievedDoc[] {
  const keys = Array.from(
    new Set(question.toUpperCase().match(/\b[A-Z][A-Z0-9]+-\d+\b/g) || [])
  );
  if (!keys.length) return [];
  const db = getDb();
  const out: RetrievedDoc[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    const [exact] = activeDocuments(db, projectId, { exact: key });
    const mentions = activeDocuments(db, projectId, { mention: key });
    for (const row of [exact, ...mentions].filter(Boolean) as DocumentRow[]) {
      const sid = row.source_id ?? String(row.id);
      if (seen.has(sid)) continue;
      seen.add(sid);
      out.push(toRetrieved(row));
    }
  }
  return out;
}

/** Merge doc lists, dedupe by source_id, cap total to bound the prompt. */
function mergeDocs(lists: RetrievedDoc[][], cap = 10): RetrievedDoc[] {
  const seen = new Set<string>();
  const out: RetrievedDoc[] = [];
  for (const list of lists)
    for (const d of list) {
      const sid = d.source_id ?? String(d.id);
      if (seen.has(sid)) continue;
      seen.add(sid);
      out.push(d);
      if (out.length >= cap) return out;
    }
  return out;
}

/** Memory: retrieve project context and stream a cited answer. */
export async function runMemory(
  question: string,
  session: Session
): Promise<HandlerResult> {
  if (session.projectId === null) {
    return { mode: "memory", staticText: "Select a project to search its memory." };
  }
  const projectId = requireProjectId(session.projectId);
  const hits = await search(question, 8, projectId);
  const boost = keyBoostDocs(question, projectId);
  const docs = mergeDocs([boost, hits], 10);

  // Consult the decision-version chain (the same source of truth the agent path
  // uses) so Chat never presents a source behind a replaced decision as the
  // current rule. Superseded sources are annotated in-context and flagged.
  const superseded = supersededSourceMap(
    getDb(),
    projectId,
    docs.map((d) => d.id)
  );
  const intent = classifyTemporalIntent(question);
  const notes = new Map<number, string>();
  for (const [documentId, rules] of superseded) {
    const label = intent === "historical" ? "FORMER RULE" : intent === "why" ? "WHY IT CHANGED" : "SUPERSEDED";
    const lines = rules.map(rule => {
      const former = `#${rule.supersededDecisionId} (${rule.previousTitle ?? "untitled"})`;
      if (rule.currentDecisionId == null) {
        return `[SUPERSEDED — ${former}. The current rule is unavailable. Do not infer it from the old rule.]`;
      }
      const reason = rule.changeReason ? ` Reason for the first change: ${rule.changeReason}` : "";
      return `[${label} — ${former} was replaced. Current decision #${rule.currentDecisionId} (${rule.currentTitle ?? "untitled"}): ${rule.currentDecision}.${reason}]`;
    });
    notes.set(documentId, lines.join("\n"));
  }

  await logActivity({ type: "memory", title: question });
  return {
    mode: "memory",
    sources: mapSources(docs, superseded),
    prompt: memoryPrompt(question, formatChunks(docs, notes)),
  };
}

/** Foresight: pre-mortem grounded only in retrieved history. */
export async function runForesight(
  proposal: string,
  session: Session
): Promise<HandlerResult> {
  if (session.projectId === null) {
    return { mode: "foresight", staticText: "Select a project to use its history for foresight." };
  }
  const docs = await search(proposal, 6, session.projectId);
  const firstLine = proposal.trim().split("\n")[0].slice(0, 120);
  await logActivity({ type: "foresight", title: "Pre-mortem", detail: firstLine });
  return {
    mode: "foresight",
    sources: mapSources(docs),
    prompt: foresightPrompt(proposal, formatChunks(docs)),
  };
}

const riskRank: Record<string, number> = { high: 0, medium: 1, low: 2 };

interface Assumption {
  text: string;
  why_load_bearing: string;
  risk: "high" | "medium" | "low";
  stated_or_implicit: "stated" | "implicit";
}

/** Assumptions: extract load-bearing assumptions from a plan (structured cards). */
export async function runAssumptions(
  plan: string,
  session: Session,
  title?: string
): Promise<HandlerResult> {
  if (!session.projectId) throw new Error("Select a project.");
  const savePlan = preparePlan(getDb(), session.projectId, title ?? "Untitled plan", plan);

  const result = await generateJSON<{ assumptions?: Assumption[] }>(
    assumptionsPrompt(plan)
  );
  const assumptions: Assumption[] = Array.isArray(result?.assumptions)
    ? result.assumptions
    : [];

  savePlan(assumptions);
  assumptions.sort((a, b) => (riskRank[a.risk] ?? 1) - (riskRank[b.risk] ?? 1));

  await logActivity({
    type: "assumptions",
    title: title?.trim() || "Untitled plan",
    detail: `${assumptions.length} assumptions surfaced`,
  });

  return {
    mode: "assumptions",
    cards: { type: "assumptions", items: assumptions },
    staticText: `Surfaced **${assumptions.length}** load-bearing assumptions, highest-risk first.`,
  };
}

/** Decisions: list the decisions already extracted for this project (cards). */
export async function runDecisions(session: Session): Promise<HandlerResult> {
  const rows = session.projectId === null ? [] : getDb()
    .prepare("SELECT * FROM decisions WHERE project_id = ? ORDER BY ts DESC, id DESC")
    .all(session.projectId) as DecisionRow[];

  const items = rows.map((r) => ({
    id: r.id,
    title: r.title,
    decision: r.decision,
    reasoning: r.reasoning,
    outcome: r.outcome,
    ts: r.ts,
    alternatives: safeParse(r.alternatives),
    people: safeParse(r.people),
    source_ids: safeParse(r.source_ids),
    source_document_id: r.source_document_id,
  }));

  return {
    mode: "decisions",
    cards: { type: "decisions", items },
    staticText: items.length
      ? `Here are the **${items.length}** decisions recorded for this project.`
      : "No decisions have been extracted yet. Import Jira / capture docs, then run **Re-extract** in the Decisions view.",
  };
}

/** Capture: store a note/doc into memory, optionally linked to a Jira ticket. */
export async function runCapture(
  content: string,
  session: Session,
  title?: string,
  jiraKey?: string | null
): Promise<HandlerResult> {
  const db = getDb();
  const memberName = session.memberId
    ? ((db.prepare("SELECT name FROM members WHERE id = ?").get(session.memberId) as
        | { name: string }
        | undefined)?.name ?? null)
    : null;

  const cleanTitle =
    (title && String(title).trim()) ||
    content.trim().split("\n")[0].slice(0, 80) ||
    "Untitled context";

  const project = session.projectId
    ? (db.prepare("SELECT * FROM projects WHERE id = ?").get(session.projectId) as
        | ProjectRow
        | undefined)
    : undefined;

  const key = jiraKey ? String(jiraKey).trim().toUpperCase() : null;
  const jiraUrl = key ? jiraIssueUrl(key, project?.jira_base_url) : null;

  const seq =
    (db.prepare("SELECT COUNT(*) AS c FROM documents WHERE source = 'upload'").get() as {
      c: number;
    }).c + 1;
  const sourceId = `UPLOAD-${seq}`;

  const embedding = encodeEmbedding(await embed(`${cleanTitle}\n${content}`));
  db.prepare(
    `INSERT INTO documents
       (source, source_id, author, ts, title, content, embedding, project_id, member_id, linked_jira_key, linked_jira_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    "upload",
    sourceId,
    memberName,
    new Date().toISOString().slice(0, 10),
    cleanTitle,
    content.trim(),
    embedding,
    session.projectId,
    session.memberId,
    key,
    jiraUrl
  );

  await logActivity({
    type: "capture",
    title: `Captured context: ${cleanTitle}`,
    detail: key ? `Linked to ${key}` : "No Jira ticket linked",
    ref: key ?? sourceId,
  });

  return {
    mode: "capture",
    staticText: `Captured **${cleanTitle}** into memory as \`${sourceId}\`${
      key ? ` and linked it to \`${key}\`` : ""
    }. It's now searchable.`,
  };
}

/** Smalltalk / help: a short conversational reply from the model. */
export async function runSmalltalk(message: string): Promise<HandlerResult> {
  return {
    mode: "smalltalk",
    prompt: message,
    system:
      "You are Tacit, an organizational-memory assistant. If the user greets you or asks what you can do, briefly explain you can: answer questions about the company's history (memory), surface hidden assumptions in a plan, run a grounded pre-mortem (foresight), list recorded decisions, and capture notes/transcripts into memory. Keep replies to 2-3 sentences.",
  };
}

function safeParse(s: string | null): unknown[] {
  if (!s) return [];
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
