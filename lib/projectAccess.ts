// The one rule for who can open a project. A person's own workspace holds one
// member for them. Joining someone else's project adds a guest member there,
// which opens that project and nothing else in the workspace.

/** True when member `m` can open project `p`. Both aliases must be in scope. */
export const OPENS = `m.team_id=p.team_id AND (
  NOT EXISTS(SELECT 1 FROM @.guest_members gm WHERE gm.member_id=m.id)
  OR EXISTS(SELECT 1 FROM @.project_access pa WHERE pa.member_id=m.id AND pa.project_id=p.id))`;

/** True when conversation `c` belongs to member `m`. Chats from before accounts belong to the workspace. */
export const OWN_CHAT = `(c.member_id=m.id OR (c.member_id IS NULL
  AND NOT EXISTS(SELECT 1 FROM @.guest_members gm WHERE gm.member_id=m.id)))`;

/** What member `m` does. Apart from creating projects, it is only a label. */
export const JOB = `(SELECT pr.job FROM @.profiles pr WHERE pr.member_id=
  coalesce((SELECT gm.account_id FROM @.guest_members gm WHERE gm.member_id=m.id),m.id))`;

export const JOBS = ["Project Manager", "Engineer", "Designer", "QA", "Founder", "Other"] as const;
/** Everyone else joins a project that a project manager made. */
export const createsProjects = (job: string | null | undefined) => job === "Project Manager";

// No characters that look alike.
const LETTERS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export function newCode(pick: (max: number) => number) {
  return Array.from({ length: 8 }, () => LETTERS[pick(LETTERS.length)]).join("");
}
export const showCode = (code: string) => `TACIT-${code.slice(0, 4)}-${code.slice(4)}`;
/** Accepts the code however it was typed or pasted. Null when it cannot be one. */
export function readCode(text: unknown) {
  if (typeof text !== "string" || text.length > 60) return null;
  const plain = text.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^TACIT(?=.{8}$)/, "");
  return plain.length === 8 && [...plain].every(c => LETTERS.includes(c)) ? plain : null;
}
export function readEmail(text: unknown) {
  const email = typeof text === "string" ? text.trim().toLowerCase() : "";
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}
