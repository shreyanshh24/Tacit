import {sql} from "./sqlDriver";
import {one} from "./operationDriver";
import { createHash, randomUUID } from "node:crypto";
import { type HistoryFlag } from "./sourceAudit";

export type ReviewRecord = "decision" | "answer";

export interface SourceReviewState {
  version: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
  undoToken?: string;
}

export function sourceReviewVersion(flags: readonly HistoryFlag[]): string | null {
  if (!flags.length) return null;
  const entries = flags.map(({ status, sourceId, documentIds }) =>
    JSON.stringify([status, sourceId, [...documentIds].sort((a, b) => a - b)])
  );
  return createHash("sha256").update(JSON.stringify([...new Set(entries)].sort())).digest("hex");
}

export function* saveSourceReview(
  projectId: number, type: ReviewRecord, id: number, version: string, memberId: number
) {
  yield sql(`
    INSERT INTO @.source_review_acknowledgments
      (project_id, record_type, record_id, version, reviewer_id, reviewed_at, review_token)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id, record_type, record_id) DO UPDATE SET
      version = excluded.version, reviewer_id = excluded.reviewer_id, reviewed_at = excluded.reviewed_at,
      review_token = excluded.review_token
    WHERE source_review_acknowledgments.version <> excluded.version
  `,projectId, type, id, version, memberId, new Date().toISOString(), randomUUID());
}

export function* state(project:number,type:ReviewRecord,id:number,flags:HistoryFlag[],member?:number){
  const version=sourceReviewVersion(flags);
  if(!version) return null;
  const row=yield* one<{reviewed_at:string;name:string|null;reviewer_id:number;token:string}>(sql(`
    SELECT r.reviewed_at,m.name,r.reviewer_id,coalesce(r.review_token,r.reviewed_at) AS token
    FROM @.source_review_acknowledgments r LEFT JOIN @.members m ON m.id=r.reviewer_id
    WHERE r.project_id=? AND r.record_type=? AND r.record_id=? AND r.version=?`,project,type,id,version));
  return {version,reviewedAt:row?.reviewed_at??null,reviewedBy:row?.name??null,
    ...(row && row.reviewer_id===member?{undoToken:row.token}:{})};
}

export function* undo(project:number,type:ReviewRecord,id:number,member:number,token:string,pg:boolean){
  const key=[project,type,id];
  const filter=" WHERE project_id=? AND record_type=? AND record_id=?";
  const row=yield* one<{reviewer_id:number;token:string}>(sql(
    "SELECT reviewer_id,coalesce(review_token,reviewed_at) AS token FROM @.source_review_acknowledgments"+filter+(pg?" FOR UPDATE":""),...key));
  if(!row) return "missing";
  if(row.reviewer_id!==member) return "forbidden";
  if(row.token!==token) return "stale";
  yield sql("DELETE FROM @.source_review_acknowledgments"+filter,...key);
  return "undone";
}
