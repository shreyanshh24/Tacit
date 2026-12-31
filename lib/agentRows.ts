import type { AgentType } from "@/components/agentUi";

export interface RowAgent {
  id: number; type: AgentType; name: string; config: Record<string, unknown>; schedule_cron: string | null;
}
export interface RowRun {
  id: number; status: string; started_at?: string | null; finished_at?: string | null;
  jira_ref?: string | null; pr_ref?: string | null;
}
export interface RowResult {
  verdict?: string; severity?: string; title?: string; summary?: string;
  decisionsChecked?: number;
  conflicts?: { decisionId?: number; title?: string; explanation?: string; code?: string }[];
}
export type State = { label: string; tone: "problem" | "active" | "clear" | "quiet"; rank: number };

const text = (value: unknown) => typeof value === "string" || typeof value === "number" ? String(value) : "";
export const prNumber = (agent: RowAgent, run?: RowRun | null) => Number(agent.config.prNumber) || Number(run?.pr_ref) || 0;

/** What this agent looks at, in words. Every setting it was created with stays visible. */
export function describeAgent(agent: RowAgent): string {
  const c = agent.config, parts: string[] = [];
  if (agent.type === "pr_quality") {
    if (c.repo) parts.push(text(c.repo));
    if (c.decisionDetails === true) parts.push("explains conflicts on GitHub");
  } else if (agent.type === "pr_security") parts.push("watches " + (text(c.baseBranch || c.branch) || "main"));
  else if (agent.type === "tester") {
    if (c.ticketKey) parts.push("tests " + text(c.ticketKey));
    if (c.branch) parts.push("on " + text(c.branch));
  } else parts.push("reads " + (text(c.folder) || "data/crm360/01_Meeting_Transcripts"));
  if (agent.schedule_cron) parts.push("schedule " + agent.schedule_cron);
  return parts.join(" · ");
}

export function agentState(run: RowRun | null, result: RowResult | null): State {
  if (!run) return { label: "Not run yet", tone: "quiet", rank: 5 };
  if (["running", "queued", "cancelling"].includes(run.status))
    return { label: run.status === "queued" ? "Waiting" : run.status === "cancelling" ? "Stopping" : "Working now", tone: "active", rank: 2 };
  if (run.status !== "done") return { label: run.status === "failed" ? "Failed" : run.status, tone: "problem", rank: 1 };
  const conflicts = result?.conflicts?.length ?? 0;
  if (conflicts) return { label: conflicts + (conflicts === 1 ? " conflict" : " conflicts"), tone: "problem", rank: 0 };
  if (result?.severity === "low") return { label: "Low risk", tone: "quiet", rank: 3 };
  if (result?.severity && result.severity !== "none") return { label: result.severity[0].toUpperCase() + result.severity.slice(1) + " risk", tone: "problem", rank: 0 };
  if (result?.verdict) return result.verdict === "pass" ? { label: "Passed", tone: "clear", rank: 4 }
    : { label: result.verdict === "fail" ? "Tests failed" : "Inconclusive", tone: "problem", rank: 1 };
  if (result?.decisionsChecked) return { label: "No conflicts", tone: "clear", rank: 4 };
  return { label: "Done", tone: "clear", rank: 4 };
}

const NUMBERS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
/** compared: reviews that were matched with a saved decision. reviewed: every finished review. */
export function headline(conflicts: number, compared: number, reviewed = compared): string {
  if (conflicts === 1) return "One change drifts from what you decided";
  if (conflicts) return `${NUMBERS[conflicts] ?? conflicts} changes drift from what you decided`;
  return compared ? "Nothing drifts from what you decided" : reviewed ? "No conflicts found" : "Nothing has been checked yet";
}

/** The line under a title. It adds what the title leaves out, so nothing is said twice. */
export function agentNote(agent: RowAgent, typeLabel: string): string {
  if (agent.name !== typeLabel || agent.type === "pr_quality" || agent.type === "scrum") return describeAgent(agent);
  return [agent.type === "pr_security" ? "Reviews each new pull request" : "Writes and runs the ticket's tests",
    agent.schedule_cron && "schedule " + agent.schedule_cron].filter(Boolean).join(" · ");
}

/** The thing this agent works on. The same rule for every type, unless someone gave it a name. */
export function agentTitle(agent: RowAgent, typeLabel: string, pullTitle?: string): string {
  const c = agent.config;
  if (agent.name && agent.name !== typeLabel) return agent.name;
  if (agent.type === "pr_quality") return pullTitle || "Pull request " + (prNumber(agent) || "");
  if (agent.type === "pr_security") return "Pull requests into " + (text(c.baseBranch || c.branch) || "main");
  if (agent.type === "tester") return [text(c.ticketKey) || "A ticket", c.branch && "on " + text(c.branch)].filter(Boolean).join(" ");
  return "Standups in " + (text(c.folder).split("/").filter(Boolean).pop() || "the transcripts folder").replace(/^\d+_/, "").replaceAll("_", " ");
}

/** One line for a whole type, such as "2 conflicts, 1 failed, 3 clear". */
export function tally(states: State[]): string {
  const count = (test: (s: State) => boolean) => states.filter(test).length;
  const conflicts = states.reduce((n, s) => n + (Number(s.label.match(/^(\d+) conflict/)?.[1]) || 0), 0);
  const failed = count(s => s.label === "Failed"), active = count(s => s.tone === "active");
  const other = count(s => s.tone === "problem" && s.label !== "Failed" && !/ conflicts?$/.test(s.label));
  const low = count(s => s.label === "Low risk"), clear = count(s => s.tone === "clear"), idle = count(s => s.label === "Not run yet");
  return [active && active + " working", conflicts && conflicts + (conflicts === 1 ? " conflict" : " conflicts"),
    other && other + " to look at", failed && failed + " failed", low && low + " low risk", clear && clear + " clear", idle && idle + " not run yet"].filter(Boolean).join(", ");
}
