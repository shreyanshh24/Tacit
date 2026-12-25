import { getSession } from "@/lib/session";
import { getDb } from "@/lib/db";

function error(message: string, status: number) {
  return Response.json({ error: message }, { status });
}

export async function GET() {
  const { projectId, memberId } = await getSession();
  if (!projectId || !memberId) return error("Select a project and member.", 403);
  const rows = getDb().prepare(`SELECT o.*, m.name AS reviewer FROM test_outcomes o
    LEFT JOIN members m ON m.id=o.reviewed_by
    WHERE o.project_id=? AND o.status IN ('pending','approved')
    ORDER BY o.status DESC,o.run_id DESC`).all(projectId) as { run_id: number; assertions: string }[];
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
  const db = getDb();
  const result = db.prepare(`UPDATE test_outcomes SET status=?,reviewed_by=?,reviewed_at=CURRENT_TIMESTAMP
    WHERE project_id=? AND run_id=? AND status='pending'`)
    .run(body.action === "approve" ? "approved" : "rejected", memberId, projectId, body.id);
  if (result.changes) return Response.json({ ok: true });
  return db.prepare("SELECT 1 FROM test_outcomes WHERE project_id=? AND run_id=?").get(projectId, body.id)
    ? error("Already reviewed.", 409) : error("Run not found.", 404);
}
