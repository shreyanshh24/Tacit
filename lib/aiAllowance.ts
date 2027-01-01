import { AiLimitError, dailyAiLimit } from "./access";
import { hosted } from "./hosted";
import type { Session } from "./session";

/** Take from this person's daily allowance before the public site's model key is used. */
export async function spendAi(session: Session | null, cost = 1) {
  if (!hosted()) return;
  const { accessDb } = await import("./workspaceDb");
  const gate = session?.memberId ? await accessDb().gate(session.memberId, null) : undefined;
  if (!gate || !(await accessDb().spend(gate.accountId, cost, dailyAiLimit()))) throw new AiLimitError();
}
