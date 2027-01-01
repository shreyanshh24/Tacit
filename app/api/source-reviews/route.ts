import { NextResponse } from "next/server";
import {featureDb} from "@/lib/workspaceDb";
import { getSession } from "@/lib/session";


export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { projectId, memberId } = await getSession({ sample: true });
  const lists = projectId === null
    ? { items: [], reviewedItems: [] }
    : await featureDb().list(projectId, memberId ?? undefined);
  return NextResponse.json({ projectId, ...lists }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const session = await getSession();
  const { projectId, memberId } = session;
  if (projectId === null || memberId === null) {
    return NextResponse.json({ error: "Select a project before marking a review." }, { status: 400 });
  }

  const body = await req.json().catch(() => null);
  const { type, id, version } = body ?? {};
  if ((type !== "decision" && type !== "answer") || !Number.isSafeInteger(id) || id <= 0 ||
      typeof version !== "string" || !/^[a-f0-9]{64}$/.test(version)) {
    return NextResponse.json({ error: "Invalid review request." }, { status: 400 });
  }

  const result=await featureDb().mark(projectId,type,id,memberId,version);

  if (result.status !== 200) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ sourceReviewState: result.sourceReviewState });
}

export async function DELETE(req: Request) {
  const { projectId, memberId } = await getSession();
  if (projectId === null || memberId === null) {
    return NextResponse.json({ error: "Select a project before undoing a review." }, { status: 400 });
  }
  const { type, id, undoToken } = (await req.json().catch(() => null)) ?? {};
  if ((type !== "decision" && type !== "answer") || !Number.isSafeInteger(id) || id <= 0 ||
      typeof undoToken !== "string" || !undoToken.length || undoToken.length > 64) {
    return NextResponse.json({ error: "Invalid undo request." }, { status: 400 });
  }

  const result = await featureDb().undo(projectId, type, id, memberId, undoToken);
  if (result === "missing") {
    return NextResponse.json({ error: "Review not found. Reopen Needs Review to refresh the list." }, { status: 404 });
  }
  if (result === "forbidden") {
    return NextResponse.json({ error: "Only the person who marked this item reviewed can undo it." }, { status: 403 });
  }
  if (result === "stale") {
    return NextResponse.json({ error: "This review has changed. Reopen Needs Review before undoing it." }, { status: 409 });
  }
  return NextResponse.json(
    { projectId, ...await featureDb().list(projectId, memberId) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
