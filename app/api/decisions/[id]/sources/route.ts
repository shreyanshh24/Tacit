import { NextResponse } from "next/server";

import { getSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import type {SourceRow} from "@/lib/memoryStore";
import {requireProjectId} from "@/lib/projectScope";
import {decisionDb,memoryDb,databaseError} from "@/lib/workspaceDb";

function sourcePaths(value: string | null): string[] {
  try {
    const paths: unknown = JSON.parse(value ?? "[]");
    return Array.isArray(paths)
      ? [...new Set(paths.filter((path): path is string => typeof path === "string" && !!path.trim()))]
      : [];
  } catch {
    return [];
  }
}

/** Match a saved citation within its decision's project and return only presentation fields. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { projectId } = await getSession({ sample: true });
  const { id } = await params;
  const decisionId = Number(id);
  const ref = new URL(req.url).searchParams.get("ref");
  const headers = { "Cache-Control": "no-store" };
  const unavailable = () => NextResponse.json({ error: "This saved source is unavailable in this project." }, {
    status: 404, headers,
  });
  if (projectId === null || !Number.isSafeInteger(decisionId) || decisionId <= 0 || !ref) return unavailable();

  const decision=await decisionDb().source(requireProjectId(projectId),decisionId).catch(databaseError);
  if(decision instanceof Response) return decision;
  if (!decision) return unavailable();
  const paths = sourcePaths(decision.source_ids);
  if (!paths.includes(ref)) return unavailable();

  const matches=await memoryDb().versions(requireProjectId(projectId),
    decision.source_document_id!==null?{id:decision.source_document_id}:{path:ref}).catch(databaseError);
  if(matches instanceof Response) return matches;
  let document: SourceRow | undefined;
  if (decision.source_document_id !== null) {
    // An exact reference must never resolve to a replacement that shares its path.
    document=matches[0];
    if (!document || (document.source_id?.trim() ? document.source_id : String(document.id)) !== ref) return unavailable();
  } else {

    if (matches.length > 1) {
      return NextResponse.json({ error: "Multiple documents match this saved source path." }, { status: 409, headers });
    }
    document = matches[0];
  }

  if (!document) return unavailable();
  if (document.quarantined_at !== null) {
    return NextResponse.json({ error: "This source is quarantined and cannot be opened." }, { status: 409, headers });
  }
  return NextResponse.json({
    projectId,
    document: {
      document_id: document.id,
      source_id: ref,
      source: document.source,
      title: document.title ?? ref,
      author: document.author,
      ts: document.ts,
      content: document.content,
      superseded_at: document.superseded_at,
      source_deleted_at: document.source_deleted_at,
      linked_jira_key: document.linked_jira_key,
      linked_jira_url: document.linked_jira_url && /^https?:\/\//i.test(document.linked_jira_url)
        ? document.linked_jira_url : null,
    },
  }, { headers });
}
