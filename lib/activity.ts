import { getDb } from "./db";
import { getSession } from "./session";

export interface LogActivityOpts {
  type: "memory" | "assumptions" | "foresight" | "jira_import" | "capture";
  title?: string;
  detail?: string;
  ref?: string;
}

/**
 * Record an attributed activity for the current session member. Best-effort:
 * never throws, so it can't break the underlying feature if there's no session.
 * Returns the new activity id (or null).
 */
export async function logActivity(opts: LogActivityOpts): Promise<number | null> {
  // Resolving the session reads request cookies. Outside a request scope — a
  // scheduled/headless agent run, a background task, a test — there is no one
  // to attribute the activity to, so skip quietly rather than logging an error
  // on every such run. A genuine DB failure below is still surfaced.
  let session;
  try {
    session = await getSession();
  } catch {
    return null;
  }
  try {
    const db = getDb();
    const res = db
      .prepare(
        `INSERT INTO activities (team_id, project_id, member_id, type, title, detail, ref)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        session.teamId,
        session.projectId,
        session.memberId,
        opts.type,
        opts.title ?? null,
        opts.detail ?? null,
        opts.ref ?? null
      );
    return Number(res.lastInsertRowid);
  } catch (e) {
    console.error("logActivity failed:", e);
    return null;
  }
}
