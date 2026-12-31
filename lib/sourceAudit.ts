import type { Database } from "better-sqlite3";

interface SharedSourceCandidate {
  id: number;
  projectId: number | null;
  source: string;
  sourceId: string;
  reason: "legacy-crm360" | "legacy-repo-path" | "ambiguous-transcript-path" | "unknown-transcript-origin";
  otherProjectCopies: number;
  quarantinedAt: string | null;
}

function auditColumns(db: Database) {
  return new Set((db.prepare("PRAGMA table_info(documents)").all() as { name: string }[])
    .map((column) => column.name));
}

export function candidateReason(hasSyncOrigin: boolean,pg=false) {
  const path=(glob:string)=>pg ? `LIKE '${glob.replace('*','%')}'` : `GLOB '${glob}'`;
  return `CASE
    ${hasSyncOrigin ? "WHEN d.sync_origin IS NOT NULL THEN NULL" : ""}
    WHEN d.source IN ('drive', 'transcript') AND d.source_id ${path('crm360/*')} THEN 'legacy-crm360'
    WHEN d.source = 'docs' AND lower(d.source_id) ${path('docs/*.md')} THEN 'legacy-repo-path'
    WHEN d.source = 'transcript' AND d.source_id ${path('transcripts/*')} THEN 'ambiguous-transcript-path'
    WHEN d.source = 'transcript' THEN 'unknown-transcript-origin'
  END`;
}

/** Report provenance clues and matching copies without returning document text. */
export function auditSharedSources(db: Database): SharedSourceCandidate[] {
  const columns = auditColumns(db);
  if (!columns.has("project_id")) {
    throw new Error("The database predates Tacit's project-scoped documents.");
  }
  return db.prepare(`
    WITH candidates AS (
      SELECT d.id, d.project_id, d.source, d.source_id,
             ${columns.has("quarantined_at") ? "d.quarantined_at" : "NULL"} AS quarantinedAt,
             ${candidateReason(columns.has("sync_origin"))} AS reason
      FROM documents d
    )
    SELECT c.id, c.project_id AS projectId, c.source, c.source_id AS sourceId,
           c.reason, c.quarantinedAt,
           (SELECT COUNT(DISTINCT copy.project_id)
            FROM documents copy JOIN documents original ON original.id = c.id
            WHERE copy.project_id IS NOT c.project_id AND copy.source = c.source
              AND copy.source_id = c.source_id AND copy.content = original.content) AS otherProjectCopies
    FROM candidates c
    WHERE c.reason IS NOT NULL
    ORDER BY c.project_id, c.id
  `).all() as SharedSourceCandidate[];
}

/** Change visibility only when the reviewed row still matches the audit criteria. */
export function setSharedSourceQuarantine(
  db: Database, projectId: number | null, documentId: number, quarantine: boolean
): boolean {
  const result = db.prepare(`
    UPDATE documents AS d
    SET quarantined_at = ${quarantine ? "COALESCE(quarantined_at, datetime('now'))" : "NULL"}
    WHERE d.project_id IS ? AND d.id = ? AND (${candidateReason(true)}) IS NOT NULL
  `).run(projectId, documentId);
  return result.changes === 1;
}

export interface SavedReference {
  sourceId: string | null;
  documentId: number | null;
  source: string | null;
  content: string | null;
}

export interface HistoryFlag {
  sourceId: string | null;
  status: "quarantined-source" | "possible-shared-source" | "legacy-path-only";
  documentIds: number[];
}

export function parseJson(value: string | null): unknown {
  try {
    return value ? JSON.parse(value) : null;
  } catch {
    return null;
  }
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

export function decisionReferences(value: unknown, sourceDocumentId?: unknown): SavedReference[] {
  const documentId = typeof sourceDocumentId === "number" && Number.isSafeInteger(sourceDocumentId) &&
    sourceDocumentId > 0 ? sourceDocumentId : null;
  const paths = Array.isArray(value) ? value.filter((sourceId): sourceId is string =>
    typeof sourceId === "string" && !!sourceId.trim()
  ) : [];
  if (!paths.length && documentId !== null) return [{ sourceId: null, documentId, source: null, content: null }];
  return paths.map((sourceId) => ({
    sourceId, documentId: paths.length === 1 ? documentId : null, source: null, content: null,
  }));
}

export function answerReferences(meta: string | null, sources: string | null): SavedReference[] {
  const legacy = parseJson(sources);
  const metadata = object(parseJson(meta));
  const savedSources = metadata?.sources ?? object(legacy)?.sources ?? legacy;
  const references: SavedReference[] = [];
  if (Array.isArray(savedSources)) {
    for (const value of savedSources) {
      const item = object(value);
      const sourceId = typeof item?.source_id === "string" && item.source_id.trim() ? item.source_id : null;
      const id = item?.document_id;
      const documentId = typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : null;
      if (sourceId === null && documentId === null) continue;
      references.push({
        sourceId,
        documentId,
        source: typeof item?.source === "string" ? item.source : null,
        content: typeof item?.content === "string" ? item.content : null,
      });
    }
  }
  const cards = object(metadata?.cards ?? object(legacy)?.cards);
  if (cards?.type === "decisions" && Array.isArray(cards.items)) {
    for (const item of cards.items) {
      const decision = object(item);
      references.push(...decisionReferences(decision?.source_ids, decision?.source_document_id));
    }
  }
  return references;
}

export function looksLikeLegacyPath({ sourceId, source }: SavedReference): boolean {
  if (!sourceId) return false;
  if (/^crm360\//.test(sourceId)) return !source || source === "drive" || source === "transcript";
  if (/^docs\/.*\.md$/i.test(sourceId)) return !source || source === "docs";
  return /^transcripts\//.test(sourceId) && (!source || source === "transcript");
}

function createReferenceReviewer(db: Database) {
  const columns = auditColumns(db);
  const projection = `d.id, d.source_id AS sourceId,
    (${candidateReason(columns.has("sync_origin"))}) IS NOT NULL AS candidate,
    ${columns.has("quarantined_at") ? "d.quarantined_at" : "NULL"} AS quarantinedAt`;
  type Match = { id: number; sourceId: string | null; candidate: number; quarantinedAt: string | null };
  const byDocumentId = db.prepare(`
    SELECT ${projection} FROM documents d
    WHERE project_id = @projectId AND id = @documentId
      AND (@sourceId IS NULL OR source_id = @sourceId
        OR (NULLIF(trim(source_id), '') IS NULL AND CAST(id AS TEXT) = @sourceId))
      AND (@source IS NULL OR source = @source)
      AND (@content IS NULL OR content = @content)
  `);
  const bySourceId = db.prepare(`
    SELECT ${projection} FROM documents d
    WHERE project_id = @projectId AND source_id = @sourceId
      ${columns.has("superseded_at") ? "AND (d.superseded_at IS NULL OR @content IS NOT NULL)" : ""}
      AND (@source IS NULL OR source = @source)
      AND (@content IS NULL OR content = @content)
    ORDER BY id
  `);
  return (projectId: number, references: SavedReference[]): HistoryFlag[] => {
    const flags = new Map<string, HistoryFlag>();
    for (const ref of references) {
      const params = { ...ref, projectId };
      const exact = ref.documentId === null ? undefined : byDocumentId.get(params) as Match | undefined;
      const matches = exact ? [exact] : bySourceId.all(params) as Match[];
      const flag=referenceFlag(ref,matches);
      if(!flag) continue;
      flags.set(JSON.stringify(flag), flag);
    }
    return [...flags.values()];
  };
}

/** Review only the saved records returned by an authorized project request. */
export function createProjectSourceReview(db: Database, projectId: number) {
  const review = createReferenceReviewer(db);
  return {
    decision: (sourceIds: unknown, documentId?: number | null) =>
      review(projectId, decisionReferences(sourceIds, documentId)),
    savedDecision: (sourceIds: string | null, documentId?: number | null) =>
      review(projectId, decisionReferences(parseJson(sourceIds), documentId)),
    answer: (meta: string | null, sources: string | null) =>
      review(projectId, answerReferences(meta, sources)),
  };
}

/** Flag saved references for review. Reports contain IDs and paths, never saved answer or decision text. */
export function auditSharedSourceHistory(db: Database) {
  const reviewReferences = createReferenceReviewer(db);
  const newCoverage = () => ({ scanned: 0, unscoped: 0, withoutReferences: 0 });
  const coverage = { decisions: newCoverage(), answers: newCoverage() };

  function review(
    counts: ReturnType<typeof newCoverage>, projectId: number | null, references: SavedReference[]
  ): HistoryFlag[] {
    counts.scanned++;
    if (projectId === null) {
      counts.unscoped++;
      return [];
    }
    if (!references.length) counts.withoutReferences++;
    return reviewReferences(projectId, references);
  }

  const decisionColumns = db.prepare("PRAGMA table_info(decisions)").all() as { name: string }[];
  const sourceDocumentColumn = decisionColumns.some(({ name }) => name === "source_document_id")
    ? "source_document_id" : "NULL AS source_document_id";
  const decisions = (db.prepare(`SELECT id, project_id AS projectId, source_ids, ${sourceDocumentColumn}
    FROM decisions ORDER BY id`).all() as {
      id: number; projectId: number | null; source_ids: string | null; source_document_id: number | null;
    }[])
    .flatMap(({ id, projectId, source_ids, source_document_id }) => {
      const references = review(coverage.decisions, projectId, decisionReferences(parseJson(source_ids), source_document_id));
      return references.length ? [{ id, projectId, references }] : [];
    });

  const chatColumns = db.prepare("PRAGMA table_info(chat_messages)").all() as { name: string }[];
  const metadataColumn = chatColumns.some(({ name }) => name === "meta") ? "m.meta" : "NULL AS meta";
  const answers = (db.prepare(`
    SELECT m.id, m.conversation_id AS conversationId, c.project_id AS projectId, ${metadataColumn}, m.sources
    FROM chat_messages m LEFT JOIN chat_conversations c ON c.id = m.conversation_id
    WHERE m.role = 'assistant'
    ORDER BY m.id
  `).all() as { id: number; conversationId: number; projectId: number | null; meta: string | null; sources: string | null }[])
    .flatMap(({ id, conversationId, projectId, meta, sources }) => {
      const references = review(coverage.answers, projectId, answerReferences(meta, sources));
      return references.length ? [{ id, conversationId, projectId, references }] : [];
    });

  return { coverage, decisions, answers };
}

export function referenceFlag(ref:SavedReference,matches:{id:number;sourceId:string|null;candidate:number|boolean;quarantinedAt:string|null}[]){
    const shared = matches.filter((row) => row.candidate);
    let flag: HistoryFlag;
    if (shared.length) {
      const allMatchesQuarantined = shared.length === matches.length &&
        shared.every((candidate) => candidate.quarantinedAt !== null);
      flag = {
        sourceId: ref.sourceId ?? shared[0].sourceId,
        status: allMatchesQuarantined ? "quarantined-source" : "possible-shared-source",
        documentIds: shared.map(({ id }) => id),
      };
    } else if (!matches.length && looksLikeLegacyPath(ref)) {
      flag = { sourceId: ref.sourceId, status: "legacy-path-only", documentIds: [] };
    } else {
      return;
    }
    return flag;
}
