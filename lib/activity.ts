import {featureDb} from "@/lib/workspaceDb";
import { usageSession } from "./aiUsage";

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
  // Resolving the session reads request cookies, or the person Chat is answering. Outside a request scope — a
  // scheduled/headless agent run, a background task, a test — there is no one
  // to attribute the activity to, so skip quietly rather than logging an error
  // on every such run. A genuine DB failure below is still surfaced.
  const session = await usageSession();
  if (!session) return null;
  try {
    return await featureDb().log(session,opts);
  } catch (e) {
    console.error("logActivity failed:", e);
    return null;
  }
}
