import type { Database } from "better-sqlite3";

/** Validate the shape of a server-derived ID. Membership is checked by the session layer. */
export type ProjectId = number & { readonly __projectBrand: unique symbol };

export class MissingProjectError extends Error {
  constructor() {
    super("No active project in this request.");
    this.name = "MissingProjectError";
  }
}

export function requireProjectId(projectId: number | null | undefined): ProjectId {
  if (typeof projectId !== "number" || !Number.isSafeInteger(projectId) || projectId <= 0) {
    throw new MissingProjectError();
  }
  return projectId as ProjectId;
}

// Generate the project predicate here. Callers can select a fixed operation,
// never supply SQL fragments that weaken the predicate.
export type DocumentLookup = { exact: string } | { mention: string } | { ids: readonly number[] };

export function activeDocuments(db: Database, projectId: ProjectId, lookup: DocumentLookup) {
  const projection = "id, source, source_id, author, ts, title, content, linked_jira_key, linked_jira_url";
  const base = `SELECT ${projection} FROM documents WHERE project_id = @projectId
    AND quarantined_at IS NULL AND superseded_at IS NULL AND source_deleted_at IS NULL`;
  const query = (suffix: string, params: Record<string, unknown>) =>
    db.prepare(base + suffix).all({ ...params, projectId }) as import("./db").DocumentRow[];
  if ("exact" in lookup) return query(" AND source_id = @key ORDER BY id LIMIT 1", { key: lookup.exact });
  if ("mention" in lookup) return query(
    " AND source_id <> @key AND content LIKE @like ORDER BY id LIMIT 3",
    { key: lookup.mention, like: `%${lookup.mention}%` }
  );
  return query(" AND id IN (SELECT value FROM json_each(@ids)) ORDER BY id", { ids: JSON.stringify(lookup.ids) });
}

export function activeDocumentsById(db: Database, projectId: ProjectId, ids: readonly number[]) {
  return activeDocuments(db, projectId, { ids });
}
