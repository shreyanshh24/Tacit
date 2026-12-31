import type { AgentType } from "./agentUi";
import { agentCode, agentColor } from "@/lib/agentColors";

export default function AgentBadge({ type, id, config = {} }: { type: AgentType; id?: number; config?: Record<string, unknown> }) {
  return <span className="agent-badge" style={{ backgroundColor: agentColor(type, config) }}>{agentCode(type, id)}</span>;
}
