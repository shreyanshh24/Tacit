import { spawn } from "node:child_process";
import { childEnvironment } from "../childEnvironment";
import type { jestEvidence } from "./testOutcomes";

type Tracker = {
  evidence: ReturnType<typeof jestEvidence>;
  scanText(text: string): void;
  scanJest(output: string): void;
};

type Events = {
  text(value: string): void;
  start(id: unknown, name: string, command: unknown): void;
  finish(id: unknown, output: string, failed: boolean): void;
  result(value: unknown, failed: boolean): void;
};

interface AgentProvider {
  binary(): string;
  args: string[];
  input(prompt: string): string;
  consume(line: string, events: Events): void;
}

const claude: AgentProvider = {
  binary: () => process.env.CLAUDE_BIN || "claude",
  args: ["-p", "--output-format", "stream-json", "--verbose",
    "--dangerously-skip-permissions", "--max-turns", "40"],
  input: prompt => prompt,
  consume(line, events) {
    const event = JSON.parse(line);
    if (event.type === "result") events.result(event.result, !!event.is_error);
    for (const block of event.message?.content ?? []) {
      if (event.type === "assistant") {
        if (block.type === "text") events.text(block.text);
        if (block.type === "tool_use") events.start(block.id, block.name, block.input?.command);
      } else if (event.type === "user" && block.type === "tool_result") {
        events.finish(block.tool_use_id, typeof block.content === "string"
          ? block.content : JSON.stringify(block.content), !!block.is_error);
      }
    }
  },
};

const antigravity: AgentProvider = {
  binary: () => process.env.AGY_BIN || "agy",
  args: ["--mode", "auto", "--disable-slash-commands", "--input-format", "stream-json",
    "--output-format", "stream-json", "--print-timeout", "260s"],
  input: content => JSON.stringify({ event: "user", message: { content } }) + "\n",
  consume(line, events) {
    const event = JSON.parse(line);
    if (event.event === "result") {
      events.result(event.result?.response, event.result?.status !== "SUCCESS");
    }
    if (event.event !== "step_update") return;
    const step = event.step_update;
    if (step.step_type !== "tool" || step.tool_name !== "run_command" ||
        !Number.isInteger(step.step_index)) return;
    const command = step.tool_info?.parameters?.CommandLine;
    if (typeof command !== "string") return;
    // A completion for another command must never verify a pending Jest run.
    const id = JSON.stringify([step.conversation_id, step.step_index, command]);
    if (step.state === "ACTIVE") events.start(id, "Bash", command);
    if (step.state === "DONE") {
      const match = /^Command exited with code ([01])\.\r?\n\r?\nCommand output:\r?\n([\s\S]*)$/
        .exec(step.tool_info.output);
      if (match) events.finish(id, match[2], match[1] === "1");
    }
  },
};

export function runAgentProvider(
  prompt: string, cwd: string, log: { line(value: string): void },
  tracker?: Tracker, name = process.env.AGENT_PROVIDER ?? "claude",
  reviewOnly = false,
): Promise<string> {
  const provider = name === "claude" ? claude : name === "antigravity" ? antigravity : undefined;
  if (!provider) throw new Error("AGENT_PROVIDER must be claude or antigravity");
  return new Promise((resolve, reject) => {
    log.line("Starting " + name);
    const args = reviewOnly && provider === antigravity
      ? [...provider.args.map(arg => arg === "auto" ? "plan" : arg), "--sandbox"]
      : provider.args;
    const child = spawn(provider.binary(), args, { cwd, env: childEnvironment() });
    let result: string | undefined;
    let failed = false;
    const events: Events = {
      text(value) {
        log.line(value);
        tracker?.scanText(value);
      },
      start(id, tool, command) {
        tracker?.evidence.start(id, tool, command);
        log.line("  ⚙ " + tool);
      },
      finish(id, output, error) {
        tracker?.evidence.finish(id, output, error);
        tracker?.scanJest(output);
        log.line("    → " + output.slice(0, 240).replace(/\n/g, " "));
      },
      result(value, error) {
        if (error || result !== undefined || typeof value !== "string" || !value.trim()) failed = true;
        else {
          result = value;
          if (provider === antigravity) events.text(value);
        }
      },
    };
    const timer = setTimeout(() => {
      failed = true;
      child.kill("SIGKILL");
    }, 280_000);
    let buffer = "";
    function consume(line: string) {
      if (!line.trim()) return;
      try { provider!.consume(line, events); }
      catch { failed = true; }
    }
    child.stdout.setEncoding("utf8").on("data", chunk => {
      const lines = (buffer + chunk).split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) consume(line);
    });
    child.stderr.resume();
    child.stdin.on("error", () => { failed = true; });
    child.on("error", error => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", code => {
      clearTimeout(timer);
      consume(buffer);
      if (failed || code !== 0 || !result) {
        tracker?.evidence.invalidate();
        reject(new Error(name + " failed or returned no valid result (exit " + code + ")"));
      } else resolve(result);
    });
    child.stdin.end(provider.input(prompt));
  });
}

/**
 * Friendly name of the model provider a given agent type runs on, for display
 * in the dashboard. Centralizes the same selection the runner/prQuality use:
 * scrum/tester/pr_security follow AGENT_PROVIDER (Claude or Antigravity);
 * pr_quality uses Antigravity when configured, otherwise Gemini.
 */
export function agentProviderLabel(type: string): string {
  const antigravity = (process.env.AGENT_PROVIDER ?? "claude") === "antigravity";
  if (type === "pr_quality") return antigravity ? "Antigravity" : "Gemini";
  return antigravity ? "Antigravity" : "Claude";
}
