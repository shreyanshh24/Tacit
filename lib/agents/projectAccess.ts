import {operationsDb} from "../workspaceDb";
import type {AgentRow} from "../db";
import { getSession } from "../session";

/** Look up an agent within the current request's active project. */
export async function getProjectAgent(id: string, options: { sample?: boolean } = {}): Promise<AgentRow | undefined> {
  const { projectId } = await getSession(options);
  const agentId = Number(id);
  if (projectId === null || !Number.isSafeInteger(agentId) || agentId <= 0) return;
  return operationsDb().agent(projectId,agentId);
}
