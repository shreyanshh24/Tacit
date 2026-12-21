import { cookies } from "next/headers";
import { getDb } from "./db";

export const SESSION_COOKIE = "tacit_session";

export interface Session {
  teamId: number | null;
  memberId: number | null;
  projectId: number | null;
}

const EMPTY: Session = { teamId: null, memberId: null, projectId: null };

function validId(id: number | null): id is number {
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0;
}

/** Resolve the demo selection against its parent records. */
export function resolveSession({ teamId, memberId, projectId }: Session): Session {
  if (!validId(teamId)) return { ...EMPTY };
  const db = getDb();
  if (!db.prepare("SELECT 1 FROM teams WHERE id = ?").get(teamId)) return { ...EMPTY };
  if (!validId(memberId) ||
      !db.prepare("SELECT 1 FROM members WHERE id = ? AND team_id = ?").get(memberId, teamId)) {
    return { ...EMPTY, teamId };
  }
  const hasProject = validId(projectId) &&
    db.prepare("SELECT 1 FROM projects WHERE id = ? AND team_id = ?").get(projectId, teamId);
  return { teamId, memberId, projectId: hasProject ? projectId : null };
}

/** Read the current demo session from the cookie (server-side). */
export async function getSession(): Promise<Session> {
  const store = await cookies();
  const raw = store.get(SESSION_COOKIE)?.value;
  if (!raw) return { ...EMPTY };
  let selection: Session;
  try {
    const p = JSON.parse(raw);
    selection = {
      teamId: typeof p.teamId === "number" ? p.teamId : null,
      memberId: typeof p.memberId === "number" ? p.memberId : null,
      projectId: typeof p.projectId === "number" ? p.projectId : null,
    };
  } catch {
    return { ...EMPTY };
  }
  return resolveSession(selection);
}

/** Persist the session cookie (call from a Route Handler). */
export async function writeSession(session: Session): Promise<void> {
  const store = await cookies();
  store.set(SESSION_COOKIE, JSON.stringify(session), {
    httpOnly: false, // demo: readable by client for convenience
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
}

export async function clearSession(): Promise<void> {
  const store = await cookies();
  store.delete(SESSION_COOKIE);
}
