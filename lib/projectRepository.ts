import {operationsDb} from "./workspaceDb";

export function projectBinding(projectId: number) {
  return operationsDb().binding(projectId);
}

export async function repositoryForProject(projectId: number | null): Promise<string | undefined> {
  if (projectId == null) return;
  const verified = await projectBinding(projectId);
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
