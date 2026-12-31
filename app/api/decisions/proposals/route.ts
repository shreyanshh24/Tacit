import { getSession } from "@/lib/session";
import {operationsDb,operationReads,databaseError} from "@/lib/workspaceDb";

function forbidden() {
  return Response.json({ error: "Select a project and member first." }, { status: 403 });
}

export async function GET() {
  const { projectId, memberId } = await getSession({ sample: true });
  if (!projectId || !memberId) return forbidden();
  const rows=await operationReads().proposals(projectId).catch(databaseError);
  if(rows instanceof Response) return rows;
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
  const { status, ...result } = await operationsDb().review(projectId, memberId, body.id, body.action);
  return Response.json(result, { status });
}
