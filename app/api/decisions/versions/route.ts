import {decisionDb} from "@/lib/workspaceDb";
import {requireProjectId} from "@/lib/projectScope";
import { getSession } from "@/lib/session";

export const runtime = "nodejs";

const validId = (id: unknown): id is number => typeof id === "number" && Number.isSafeInteger(id) && id > 0;

export async function POST(request: Request) {
  const {projectId, memberId} = await getSession();
  if (!projectId || !memberId) return Response.json({error:"Select a project first."},{status:403});
  const body = request.headers.get("content-type")?.split(";")[0] === "application/json"
    ? await request.json().catch(() => null) : null;
  const invalid = () => Response.json({error:"Choose one replacement and give a reason."},{status:400});
  if (!validId(body?.id) || typeof body.reason !== "string" || !body.reason.trim() ||
      body.reason.length > 500) return invalid();
  const base = {id:body.id, reason:body.reason.trim()};
  if (body.replacementId !== undefined) {
    if (!validId(body.replacementId) || body.text !== undefined || body.id === body.replacementId)
      return invalid();
  } else if (typeof body.text !== "string" || !body.text.trim() || body.text.length > 4000 ||
      (body.title !== undefined && (typeof body.title !== "string" || body.title.length > 200))) return invalid();

  const {status,...result} = await decisionDb().revise(requireProjectId(projectId),memberId,body.replacementId !== undefined
    ? {...base,replacementId:body.replacementId}
    : {...base,text:body.text.trim(),title:body.title?.trim()});
  return Response.json(result,{status});
}
