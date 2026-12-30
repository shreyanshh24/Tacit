import type { getSession } from "./session";
import {featureDb} from "@/lib/workspaceDb";

export async function canAccessActivity(id:number,session:Awaited<ReturnType<typeof getSession>>) {
  return !!session.memberId && !!session.teamId && await featureDb().access(session.teamId,id);
}
