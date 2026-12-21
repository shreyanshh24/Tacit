import { getDb, type AgentRow } from "../db";
import { getSession } from "../session";

/** Look up an agent within the current request's active project. */
export async function getProjectAgent(id: string): Promise<AgentRow | undefined> {
  const { projectId } = await getSession();
  const agentId = Number(id);
  if (projectId === null || !Number.isSafeInteger(agentId) || agentId <= 0) return;
  return getDb().prepare("SELECT * FROM agents WHERE id = ? AND project_id = ?")
    .get(agentId, projectId) as AgentRow | undefined;
}
