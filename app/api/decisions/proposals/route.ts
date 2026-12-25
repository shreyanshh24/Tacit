import { getSession } from "@/lib/session";
import { getDb } from "@/lib/db";
import { reviewProposal } from "@/lib/agents/scrumProposals";

function forbidden() {
  return Response.json({ error: "Select a project and member first." }, { status: 403 });
}

export async function GET() {
  const { projectId, memberId } = await getSession();
  if (!projectId || !memberId) return forbidden();
  const rows = getDb().prepare(`SELECT p.id, p.run_id, p.created_at, p.payload, e.filename, e.transcript
    FROM scrum_proposals p JOIN scrum_evidence e ON e.run_id=p.run_id
    WHERE p.project_id=? AND p.status='pending' ORDER BY p.id DESC`).all(projectId) as {payload: string}[];
  return Response.json({ proposals: rows.map(({ payload, ...row }) => ({ ...JSON.parse(payload), ...row })) },
    { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const { projectId, memberId } = await getSession();
  if (!projectId || !memberId) return forbidden();
  const body = req.headers.get("content-type")?.split(";")[0] === "application/json"
    ? await req.json().catch(() => null) : null;
  if (!Number.isSafeInteger(body?.id) || body.id <= 0 || !["approve", "reject"].includes(body.action)) {
    return Response.json({ error: "Choose a proposal and approve or reject it." }, { status: 400 });
  }
  const { status, ...result } = reviewProposal(getDb(), projectId, memberId, body.id, body.action);
  return Response.json(result, { status });
}
