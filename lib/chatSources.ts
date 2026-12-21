import type { Database } from "better-sqlite3";
import type { SourceDoc } from "@/components/SourcesProvider";

function parseSavedPayload(value: string | null): unknown {
  try {
    return value ? JSON.parse(value) : null;
  } catch {
    return null;
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function savedText(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

type DocumentVersion = Pick<SourceDoc, "title" | "author" | "ts" | "source" | "content" |
  "superseded_at" | "source_deleted_at" | "linked_jira_key" | "linked_jira_url"> & {
  source_id: string | null;
  quarantined_at: string | null;
};

/** Read only sources saved with this answer. A filename alone cannot identify a historical copy. */
export function createChatSourceReader(db: Database, projectId: number) {
  const findVersion = db.prepare(`SELECT source_id, title, author, ts, source, content, quarantined_at,
    superseded_at, source_deleted_at, linked_jira_key, linked_jira_url
    FROM documents WHERE id = ? AND project_id = ?`);
  const existsOutsideProject = db.prepare("SELECT 1 FROM documents WHERE id = ? AND project_id IS NOT ?");
  const quarantinedSnapshot = db.prepare(`SELECT 1 FROM documents WHERE project_id = ? AND source_id = ?
    AND content = ? AND (? IS NULL OR source = ?) AND quarantined_at IS NOT NULL LIMIT 1`);
  const jiraDeletion = db.prepare("SELECT confirmed_at FROM jira_issue_deletions WHERE project_id = ? AND issue_key = ?").pluck();

  return (meta: string | null, sources: string | null) => {
    const metadata = record(parseSavedPayload(meta));
    const legacy = parseSavedPayload(sources);
    const legacyMetadata = record(legacy);
    const savedSources = metadata?.sources ?? legacyMetadata?.sources ?? legacy;
    const cards = metadata?.cards ?? legacyMetadata?.cards ?? null;
    const resolved = Array.isArray(savedSources) ? savedSources.flatMap((raw): SourceDoc[] => {
      const item = record(raw);
      if (!item) return [];
      const documentId = typeof item.document_id === "number" && Number.isSafeInteger(item.document_id) &&
        item.document_id > 0 ? item.document_id : undefined;
      const savedPath = savedText(item.source_id)?.trim();
      const sourceId = savedPath || (documentId === undefined ? null : String(documentId));
      if (!sourceId) return [];

      const unavailable = (reason: string): SourceDoc[] => [{ source_id: sourceId, unavailable_reason: reason }];
      const version = documentId === undefined ? undefined : findVersion.get(documentId, projectId) as DocumentVersion | undefined;
      const originalText = savedText(item.content);
      const originalKind = savedText(item.source);
      if (version && ((savedPath && (version.source_id?.trim() || String(documentId)) !== savedPath) ||
          (originalKind !== null && version.source !== originalKind))) {
        return unavailable("The exact saved source is unavailable.");
      }
      if (!version && documentId !== undefined && existsOutsideProject.get(documentId, projectId)) {
        return unavailable("The saved source is unavailable in this project.");
      }
      if (version?.quarantined_at || (!version && originalText !== null &&
          quarantinedSnapshot.get(projectId, sourceId, originalText, originalKind, originalKind))) {
        return unavailable("This source is quarantined and cannot be opened.");
      }

      const content = originalText ?? version?.content;
      if (content == null) return unavailable("This answer has no exact saved copy of the source.");
      // Context text takes precedence even when an old document row has since changed.
      const matchingVersion = content === version?.content ? version : undefined;
      const jiraUrl = savedText(item.linked_jira_url) ?? matchingVersion?.linked_jira_url;
      const source = originalKind ?? version?.source ?? null;
      const deletionDate = source === "jira" && savedPath ? jiraDeletion.get(projectId, savedPath) as string | undefined : undefined;
      return [{
        document_id: documentId,
        source_id: sourceId,
        title: savedText(item.title) ?? matchingVersion?.title ?? sourceId,
        author: savedText(item.author) ?? matchingVersion?.author ?? null,
        ts: savedText(item.ts) ?? matchingVersion?.ts ?? null,
        source,
        content,
        score: typeof item.score === "number" ? item.score : undefined,
        saved_with_answer: true,
        superseded_at: matchingVersion?.superseded_at ?? null,
        source_deleted_at: matchingVersion?.source_deleted_at ?? deletionDate ?? null,
        linked_jira_key: savedText(item.linked_jira_key) ?? matchingVersion?.linked_jira_key ?? null,
        linked_jira_url: jiraUrl && /^https?:\/\//i.test(jiraUrl) ? jiraUrl : null,
      }];
    }) : null;
    return { sources: resolved, cards };
  };
}
