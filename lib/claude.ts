import type { ReportUsage } from "./aiUsage";
import { spawn } from "child_process";
import { childEnvironment } from "./childEnvironment";
const CLAUDE_BIN = process.env.CLAUDE_BIN || "claude";
// A small, fast model for cheap calls like the chat intent classifier.
export const FAST_MODEL =
  process.env.CLAUDE_FAST_MODEL || "claude-haiku-4-5-20251001";

interface ClaudeResult {
  usage?: {input_tokens?: number; output_tokens?: number;
    cache_creation_input_tokens?: number; cache_read_input_tokens?: number};
  total_cost_usd?: number;
  modelUsage?: Record<string,unknown>;
}

// Use the final CLI envelope, never sum assistant events across turns.
export function claudeUsage(result: ClaudeResult) {
  const u = result.usage;
  const models = Object.keys(result.modelUsage ?? {});
  const input = u?.input_tokens == null ? undefined : u.input_tokens +
    (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  const output = u?.output_tokens;
  return {
    model: models.length === 1 ? models[0] : undefined,
    inputTokens: input, outputTokens: output,
    totalTokens: input == null || output == null ? undefined : input + output,
    costUsd: result.total_cost_usd,
    ...(u?.cache_read_input_tokens || u?.cache_creation_input_tokens ? {cached:true} : {}),
  };
}

export interface GenOpts {
  report?: ReportUsage;
  system?: string;
  model?: string;
  maxTurns?: number;
  timeoutMs?: number;
  cwd?: string;
}

/** Spawn `claude` with the given args, feeding `prompt` on stdin. Resolves stdout. */
function spawnClaude(
  prompt: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number } = {}
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(CLAUDE_BIN, args, {
      cwd: opts.cwd,
      env: childEnvironment(),
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("claude -p timed out"));
    }, opts.timeoutMs ?? 120_000);

    child.stdout.on("data", (d) => (out += d.toString()));
    child.stderr.on("data", (d) => (err += d.toString()));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`claude exited ${code}: ${err.slice(0, 400)}`));
    });
    child.stdin.write(prompt);
    child.stdin.end();
  });
}

function baseArgs(opts: GenOpts, format: "json" | "stream-json"): string[] {
  const args = ["-p", "--output-format", format];
  if (format === "stream-json") args.push("--verbose");
  args.push("--max-turns", String(opts.maxTurns ?? 1));
  if (opts.model) args.push("--model", opts.model);
  return args;
}

function withSystem(prompt: string, system?: string): string {
  return system ? `${system}\n\n${prompt}` : prompt;
}

/** One-shot text generation via `claude -p --output-format json`. */
export async function claudeGenerate(
  prompt: string,
  opts: GenOpts = {}
): Promise<string> {
  const raw = await spawnClaude(
    withSystem(prompt, opts.system),
    baseArgs(opts, "json"),
    { cwd: opts.cwd, timeoutMs: opts.timeoutMs }
  );
  try {
    const obj = JSON.parse(raw);
    if (obj) opts.report?.(claudeUsage(obj));
    if (obj?.is_error) throw new Error(obj?.result || "claude returned an error");
    return String(obj?.result ?? "");
  } catch (e) {
    // If the envelope didn't parse, surface the raw output (trimmed).
    if (raw && !raw.startsWith("{")) return raw.trim();
    throw e;
  }
}

/** Parse a JSON object out of model text, tolerating ```json fences and prose. */
export function parseJsonLoose<T = unknown>(text: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    const cleaned = text.replace(/```json\n?|```/g, "").trim();
    try {
      return JSON.parse(cleaned) as T;
    } catch {
      const start = cleaned.search(/[{[]/);
      const end = Math.max(cleaned.lastIndexOf("}"), cleaned.lastIndexOf("]"));
      if (start >= 0 && end > start) {
        return JSON.parse(cleaned.slice(start, end + 1)) as T;
      }
      throw new Error("Could not parse JSON from model output");
    }
  }
}

/** Ask the CLI for JSON and tolerate fenced output. */
export async function generateJSON<T = unknown>(
  prompt: string,
  system?: string,
  opts: GenOpts = {}
): Promise<T> {
  const text = await claudeGenerate(
    `${prompt}\n\nRespond with ONLY valid JSON. No markdown fences, no commentary.`,
    { ...opts, system }
  );
  return parseJsonLoose<T>(text);
}

/**
 * Streaming text generation. Yields text chunks. With the claude provider we
 * parse the stream-json event log and emit each assistant text block as it
 * arrives (turn-granular; good enough for the chat UI).
 */
export async function* streamText(
  prompt: string,
  system?: string,
  opts: GenOpts = {}
): AsyncGenerator<string> {

  const args = baseArgs(opts, "stream-json");
  const child = spawn(CLAUDE_BIN, args, { cwd: opts.cwd, env: childEnvironment() });
  child.stdin.write(withSystem(prompt, system));
  child.stdin.end();

  const timeoutMs = opts.timeoutMs ?? 120_000;
  const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);

  let buf = "";
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d.toString()));

  // Async queue bridging the 'data' callback to this generator.
  const queue: string[] = [];
  let done = false;
  let errorMsg: string | null = null;
  let notify: (() => void) | null = null;
  const wake = () => {
    if (notify) {
      const n = notify;
      notify = null;
      n();
    }
  };

  const emitted = new Set<string>();
  function handleLine(line: string) {
    line = line.trim();
    if (!line) return;
    let evt: ClaudeResult & { type?: string; error?: string; message?: { content?: { type?: string; text?: string }[] } };
    try {
      evt = JSON.parse(line);
    } catch {
      return;
    }
    if (evt.type === "result") opts.report?.(claudeUsage(evt));
    if (evt.error === "authentication_failed") {
      errorMsg = "Claude authentication failed";
      return;
    }
    if (evt.type === "assistant" && evt.message?.content) {
      for (const block of evt.message.content) {
        if (block.text?.startsWith("Failed to authenticate: OAuth session expired")) {
          errorMsg = "Claude authentication failed";
          continue;
        }
        if (block.type === "text" && block.text && !emitted.has(block.text)) {
          emitted.add(block.text);
          queue.push(block.text);
          wake();
        }
      }
    }
  }

  child.stdout.on("data", (d) => {
    buf += d.toString();
    let idx: number;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      handleLine(line);
    }
  });
  child.on("error", (e) => {
    errorMsg = e.message;
    done = true;
    wake();
  });
  child.on("close", (code) => {
    clearTimeout(timer);
    if (buf.trim()) handleLine(buf);
    if (code !== 0 && !errorMsg) {
      errorMsg = `claude exited ${code}: ${stderr.slice(0, 300)}`;
    }
    done = true;
    wake();
  });

  while (true) {
    if (queue.length) {
      yield queue.shift() as string;
      continue;
    }
    if (done) {
      if (errorMsg) throw new Error(errorMsg);
      return;
    }
    await new Promise<void>((r) => (notify = r));
  }
}

/** Human-readable error line. */
export function friendlyError(err: unknown): string {
  const msg = String((err as Error)?.message ?? err);
  if (/OAuth session expired|Claude authentication failed/i.test(msg)) {
    return "Claude sign-in expired. Run claude auth login on the server and try again.";
  }
  if (/ENOENT|not found/i.test(msg)) {
    return "The `claude` CLI was not found. Install Claude Code and ensure `claude` is on PATH (Agents/Chat run it locally).";
  }
  if (/timed out/i.test(msg)) return "The model call timed out. Try again.";
  return `Model error: ${msg.slice(0, 300)}`;
}
