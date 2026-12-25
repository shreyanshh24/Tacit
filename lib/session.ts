import { createHash, randomBytes } from "node:crypto";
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


/** Never allow legacy profile selection alongside verified accounts. */
export function demoMode() {
  return process.env.TACIT_DEMO_MODE === "true" && process.env.NODE_ENV !== "production"
    && !process.env.GOOGLE_CLIENT_ID?.trim()
    && !getDb().prepare("SELECT 1 FROM google_accounts LIMIT 1").get();
}

export const hashToken = (value: string) => createHash("sha256").update(value).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");
export const cookieOptions = {
  httpOnly: true, sameSite: "lax" as const, path: "/", secure: process.env.NODE_ENV === "production",
};

export async function getSession(): Promise<Session> {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!raw) return { ...EMPTY };
  if (demoMode()) {
    try { return resolveSession(JSON.parse(raw)); } catch { return { ...EMPTY }; }
  }
  if (!process.env.GOOGLE_CLIENT_ID?.trim()) return { ...EMPTY };
  const row = getDb().prepare(`SELECT m.id AS memberId, m.team_id AS teamId, s.project_id AS projectId
    FROM auth_sessions s JOIN google_accounts g ON g.member_id=s.member_id
    JOIN members m ON m.id=g.member_id WHERE s.token_hash=? AND s.expires_at>?`)
    .get(hashToken(raw), Date.now()) as Session | undefined;
  return row ? resolveSession(row) : { ...EMPTY };
}

export async function signInGoogle(subject: string, email: string, name: string) {
  const store = await cookies();
  const previous = store.get(SESSION_COOKIE)?.value;
  const token = newToken();
  const now = Date.now();
  const lifetime = 7 * 24 * 3600;
  const db = getDb();
  db.transaction(() => {
    const account = db.prepare("SELECT member_id FROM google_accounts WHERE subject=?")
      .get(subject) as {member_id: number} | undefined;
    let member = account?.member_id;
    if (!member) {
      const team = db.prepare("INSERT INTO teams(name) VALUES(?)").run(name + "'s workspace").lastInsertRowid;
      member = Number(db.prepare("INSERT INTO members(team_id,name,email,role) VALUES(?,?,?,'Admin')")
        .run(team,name,email).lastInsertRowid);
      db.prepare("INSERT INTO google_accounts(subject,member_id,verified_at) VALUES(?,?,?)").run(subject,member,now);
    } else {
      db.prepare("UPDATE members SET email=?,name=? WHERE id=?").run(email,name,member);
      db.prepare("UPDATE google_accounts SET verified_at=? WHERE subject=?").run(now,subject);
    }
    db.prepare("DELETE FROM auth_sessions WHERE expires_at<=? OR token_hash=?").run(now,hashToken(previous ?? ""));
    db.prepare("INSERT INTO auth_sessions(token_hash,member_id,expires_at) VALUES(?,?,?)")
      .run(hashToken(token),member,now + lifetime * 1000);
  }).immediate();
  store.set(SESSION_COOKIE,token,{...cookieOptions,maxAge:lifetime});
}

export async function writeSession(session: Session): Promise<void> {
  const store = await cookies();
  if (demoMode()) {
    store.set(SESSION_COOKIE,JSON.stringify(session),{...cookieOptions,maxAge:30*86400});
    return;
  }
  const current = await getSession();
  if (!current.memberId || current.memberId !== session.memberId || current.teamId !== session.teamId ||
      resolveSession(session).projectId !== session.projectId) throw new Error("Invalid session selection.");
  const raw = store.get(SESSION_COOKIE)?.value;
  if (!raw || !getDb().prepare("UPDATE auth_sessions SET project_id=? WHERE token_hash=? AND member_id=? AND expires_at>?")
    .run(session.projectId,hashToken(raw),session.memberId,Date.now()).changes) throw new Error("Session expired.");
}

export async function clearSession(): Promise<void> {
  const store = await cookies();
  const raw = store.get(SESSION_COOKIE)?.value;
  if (raw) getDb().prepare("DELETE FROM auth_sessions WHERE token_hash=?").run(hashToken(raw));
  store.delete(SESSION_COOKIE);
}
