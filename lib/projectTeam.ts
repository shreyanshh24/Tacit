import type { Person } from "./teamStore";

export interface ProjectTeam {
  people: Person[];
  you: number;
  /** Only the owner gets this. */
  owner: null | {
    code: string | null; invites: string[];
    requests: { accountId: number; name: string; email: string | null; job: string | null; createdAt: string }[];
  };
}
const CHANGED = "tacit-team-changed";
export const teamChanged = () => window.dispatchEvent(new Event(CHANGED));
export function onTeamChange(listen: () => void) {
  window.addEventListener(CHANGED, listen);
  return () => window.removeEventListener(CHANGED, listen);
}
export async function projectTeam(signal?: AbortSignal): Promise<ProjectTeam> {
  const response = await fetch("/api/project-team", { signal });
  const data = await response.json();
  if (!response.ok || !Array.isArray(data.people)) throw new Error("Could not load members");
  return data;
}
