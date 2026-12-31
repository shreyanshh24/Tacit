import type { AgentType } from "@/components/agentUi";

// Light enough for dark text in both themes. Names are saved, so do not rename them.
export const AGENT_COLORS = {
  smoke: "#8fb4d1", ice: "#c0dfe8", moss: "#a9c07a", sand: "#e6cc80",
  clay: "#e0a884", rust: "#e57f60", rose: "#dd98a4", plum: "#bd9ad0",
} as const;
export type AgentColor = keyof typeof AGENT_COLORS;
export const isAgentColor = (value: unknown): value is AgentColor => typeof value === "string" && Object.hasOwn(AGENT_COLORS, value);

// Agents made before colours existed get one from their type.
const FALLBACK: Record<AgentType, AgentColor> = { pr_quality: "smoke", pr_security: "clay", tester: "moss", scrum: "plum" };
export const agentColor = (type: AgentType, config: Record<string, unknown>) =>
  AGENT_COLORS[isAgentColor(config.color) ? config.color : FALLBACK[type]];

const CODE: Record<AgentType, string> = { pr_quality: "PQ", pr_security: "PS", tester: "TT", scrum: "DS" };
/** A short name that never changes, such as PQ-12. */
export const agentCode = (type: AgentType, id?: number) => CODE[type] + (id ? "-" + id : "");
