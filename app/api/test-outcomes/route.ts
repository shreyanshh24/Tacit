import { getSession } from "@/lib/session";
import {operationsDb,operationReads,databaseError} from "@/lib/workspaceDb";

function error(message: string, status: number) {
  return Response.json({ error: message }, { status });
}

export async function GET() {
  const { projectId, memberId } = await getSession({ sample: true });
  if (!projectId || !memberId) return error("Select a project and member.", 403);
  const rows=await operationReads().outcomes(projectId).catch(databaseError);
  if(rows instanceof Response) return rows;
  return Response.json({ outcomes: rows.map(({ assertions, ...row }) =>
    ({ ...row, id: row.run_id, tests: JSON.parse(assertions) })) }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const { projectId, memberId } = await getSession();
  if (!projectId || !memberId) return error("Select a project and member.", 403);
  const body = req.headers.get("content-type")?.split(";")[0] === "application/json"
    ? await req.json().catch(() => null) : null;
  if (!Number.isSafeInteger(body?.id) || body.id <= 0 || !["approve","reject"].includes(body.action))
    return error("Choose a run and approve or reject it.", 400);
  const status=await operationsDb().reviewTest(projectId,memberId,body.id,body.action);
  if(status===200) return Response.json({ok:true});
  return error(status===409?"Already reviewed.":status===403?"Invalid reviewer.":"Run not found.",status);
}
