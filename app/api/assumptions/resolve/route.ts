import { getSession } from "@/lib/session";
import {decisionDb} from "@/lib/workspaceDb";
import {requireProjectId} from "@/lib/projectScope";
import { RESOLUTION_STATES, type ResolutionStatus } from "@/lib/assumptionChanges";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function error(message: string, status: number) {
  return Response.json({ error: message }, { status });
}

/** Record a human resolution (valid | needs-revision | invalid) of an assumption warning. */
export async function POST(req: Request) {
  const { projectId, memberId } = await getSession();
  if (!projectId || !memberId) return error("Select a project and member.", 403);

  const body = req.headers.get("content-type")?.split(";")[0] === "application/json"
    ? await req.json().catch(() => null) : null;
  const assumptionId = body?.assumptionId;
  const decisionId = body?.decisionId;
  const status = body?.status;
  if (
    !Number.isSafeInteger(assumptionId) || assumptionId <= 0 ||
    !Number.isSafeInteger(decisionId) || decisionId <= 0 ||
    !RESOLUTION_STATES.includes(status)
  ) {
    return error("Provide an assumption, its current decision, and a valid status.", 400);
  }
  const explanation = typeof body.explanation === "string" ? body.explanation.slice(0, 2000) : null;

  const result = await decisionDb().resolve(requireProjectId(projectId), {
    assumptionId, decisionId, status: status as ResolutionStatus, memberId, explanation,
  });
  return result.status === 200 ? Response.json({ ok: true }) : error(result.error!, result.status);
}
