import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { accessDb, liveDb } from "./workspaceDb";
import { mayOpen } from "./access";
import { hosted } from "./hosted";

export const SESSION_COOKIE = "tacit_session";

export interface Session {
  teamId: number | null;
  memberId: number | null;
  projectId: number | null;
}

const EMPTY: Session = { teamId: null, memberId: null, projectId: null };

export const resolveSession = (session:Session)=>liveDb().resolve(session);

/** Never allow legacy profile selection alongside verified accounts. */
export async function demoMode() {
  return process.env.TACIT_DEMO_MODE === "true" && process.env.NODE_ENV !== "production"
    && !process.env.GOOGLE_CLIENT_ID?.trim()
    && !(await liveDb().hasAccounts());
}

export const hashToken = (value: string) => createHash("sha256").update(value).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");
export const cookieOptions = {
  httpOnly: true, sameSite: "lax" as const, path: "/", secure: process.env.NODE_ENV === "production",
};

/**
 * Who is asking, and which project they have open.
 *
 * On the public site the shared sample is read-only. A route sees it only by
 * asking for it, so every route that changes something refuses it by default.
 */
export async function getSession({ sample = false } = {}): Promise<Session> {
  const session = await verifiedSession();
  if (!hosted() || !session.memberId || !session.projectId) return session;
  const gate = await accessDb().gate(session.memberId, session.projectId);
  return gate && mayOpen(gate) && (sample || !gate.sample) ? session : { ...session, projectId: null };
}

/** True while the shared sample is the open project. */
export async function inSample(session: Session) {
  return hosted() && !!session.memberId && !!session.projectId
    && !!(await accessDb().gate(session.memberId, session.projectId))?.sample;
}

async function verifiedSession(): Promise<Session> {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!raw) return { ...EMPTY };
  if (await demoMode()) {
    try { return await resolveSession(JSON.parse(raw)); } catch { return { ...EMPTY }; }
  }
  if (!process.env.GOOGLE_CLIENT_ID?.trim()) return { ...EMPTY };
  return await liveDb().session(hashToken(raw),Date.now()) ?? { ...EMPTY };
}

export async function signInGoogle(subject: string, email: string, name: string) {
  const store = await cookies();
  const previous = store.get(SESSION_COOKIE)?.value;
  const token = newToken();
  const now = Date.now();
  const lifetime = 30 * 24 * 3600;
  await liveDb().login(subject,email,name,hashToken(previous ?? ""),hashToken(token),now,now+lifetime*1000);
  store.set(SESSION_COOKIE,token,{...cookieOptions,maxAge:lifetime});
}

export async function writeSession(session: Session): Promise<void> {
  const store = await cookies();
  if (await demoMode()) {
    store.set(SESSION_COOKIE,JSON.stringify(session),{...cookieOptions,maxAge:30*86400});
    return;
  }
  // The account decides which member and workspace go with a project, never the browser.
  const raw = store.get(SESSION_COOKIE)?.value;
  if (!raw || !(await liveDb().select(hashToken(raw),session.projectId,Date.now()))) throw new Error("Invalid session selection.");
}

export async function clearSession(): Promise<void> {
  const store = await cookies();
  const raw = store.get(SESSION_COOKIE)?.value;
  // This browser is signed out even when the database cannot be reached.
  store.delete(SESSION_COOKIE);
  if (raw) await liveDb().revoke(hashToken(raw))
    .catch(() => console.warn("[tacit] signed out here, but the saved session could not be removed"));
}
