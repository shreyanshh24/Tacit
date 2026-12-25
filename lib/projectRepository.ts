import { getDb } from "./db";

export function projectBinding(projectId: number) {
  return getDb().prepare(`SELECT g.member_id, b.repo, b.repository_id FROM projects p
    JOIN google_accounts g ON g.member_id=p.owner_member_id
    LEFT JOIN github_projects b ON b.project_id=p.id AND b.member_id=g.member_id
    WHERE p.id=?`).get(projectId) as {member_id:number; repo:string|null; repository_id:number|null}|undefined;
}

export function repositoryForProject(projectId: number | null): string | undefined {
  if (projectId == null) return;
  const verified = projectBinding(projectId);
  if (verified) return verified.repo ?? undefined;
  const raw = process.env.TACIT_SOURCE_REPOSITORIES?.trim();
  if (!raw) return;
  let bindings: unknown;
  try { bindings = JSON.parse(raw); }
  catch { throw new Error("Invalid TACIT_SOURCE_REPOSITORIES JSON."); }
  if (!bindings || typeof bindings !== "object" || Array.isArray(bindings)) {
    throw new Error("TACIT_SOURCE_REPOSITORIES must map project IDs to owner/repo names.");
  }
  const assigned = new Set<string>();
  let repo: string | undefined;
  for (const [key, value] of Object.entries(bindings)) {
    if (!/^[1-9]\d*$/.test(key) ||
        typeof value !== "string" || !/^[a-z\d](?:[a-z\d-]*[a-z\d])?\/[a-z\d_.-]+$/i.test(value) ||
        [".", ".."].includes(value.split("/")[1])) {
      throw new Error("TACIT_SOURCE_REPOSITORIES contains an invalid project ID or repository name.");
    }
    const normalized = value.toLowerCase();
    if (assigned.has(normalized)) throw new Error("A GitHub repository must belong to only one project.");
    assigned.add(normalized);
    if (key === String(projectId)) repo = normalized;
  }
  return repo;
}
