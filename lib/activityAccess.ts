import { getSession } from "./session";
import { getDb } from "./db";

export async function canAccessActivity(id: number) {
  const session = await getSession();
  return !!session.memberId && !!session.teamId && !!getDb()
    .prepare("SELECT 1 FROM activities WHERE id=? AND team_id=?").get(id,session.teamId);
}
