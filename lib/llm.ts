import { startUsage, usageSession, type ReportUsage } from "./aiUsage";
import { AiLimitError } from "./access";
import { spendAi } from "./aiAllowance";
import { openai } from "./openai";
import * as claude from "./claude";
import * as gemini from "./gemini";
import { CHAT_BUDGET_MS, GeminiBudget } from "./geminiBudget";

export { parseJsonLoose } from "./claude";

export interface GenOpts {
  timeoutMs?: number;
  fast?: boolean;
}

export interface ModelAdapter {
  generateJSON(prompt: string, system: string | undefined, opts: GenOpts, report: ReportUsage): Promise<unknown>;
  streamText(prompt: string, system: string | undefined, opts: GenOpts, report: ReportUsage): AsyncIterable<string>;
  friendlyError(error: unknown): string;
  chatBudget?(started: number): {
    remaining(): number;
    wait<T>(start: () => Promise<T>): Promise<T>;
  };
}

const adapters: Record<string, ModelAdapter> = {
  openai,
  gemini: {
    generateJSON: (prompt, system, opts, report) => gemini.generateJSON(prompt, system, opts.timeoutMs, report),
    streamText: (prompt, system, opts, report) => gemini.streamText(prompt, system, opts.timeoutMs, report),
    friendlyError: error => gemini.friendlyGeminiError(error),
    chatBudget: started => new GeminiBudget(CHAT_BUDGET_MS, started),
  },
  claude: {
    generateJSON: (prompt, system, opts, report) => claude.generateJSON(prompt, system, {
      report, timeoutMs: opts.timeoutMs, model: opts.fast ? claude.FAST_MODEL : undefined,
    }),
    streamText: (prompt, system, opts, report) => claude.streamText(prompt, system, {
      report, timeoutMs: opts.timeoutMs, model: opts.fast ? claude.FAST_MODEL : undefined,
    }),
    friendlyError: claude.friendlyError,
  },
};

function transient(error: unknown) {
  const status = (error as {status?:number} | null)?.status;
  return status === 502 || status === 503 || status === 504 ||
    (status == null && error instanceof Error && error.message === "Gemini request timed out");
}

class FallbackError extends Error {}

// Deployment-wide authorization, never selected by a prompt or request field.
export function createGateway(provider = "gemini", registry = adapters, fallback = "") {
  const name = provider.trim().toLowerCase();
  if (!Object.hasOwn(registry,name)) {
    throw new Error("Invalid LLM_PROVIDER. Choose " + Object.keys(registry).join(" or "));
  }
  const primary = registry[name];
  const backup = fallback.trim().toLowerCase();
  if (backup && (name !== "gemini" || backup !== "openai" || !Object.hasOwn(registry,backup))) {
    throw new Error("Invalid fallback. Only Gemini to OpenAI is supported.");
  }

  // One session and one deadline per logical request. Each provider has its own meter.
  async function* run(operation: "json" | "stream", prompt:string, system:string|undefined, opts:GenOpts) {
    const started = performance.now();
    const limit = opts.timeoutMs ?? (operation === "stream" ? CHAT_BUDGET_MS : 60_000);
    const session = await usageSession();
    await spendAi(session);
    let firstError: unknown;
    for (const id of backup ? [name,backup] : [name]) {
      const adapter = registry[id];
      const remaining = limit - (performance.now()-started);
      if (backup && remaining <= 0) throw firstError ?? new Error("Gemini request timed out");
      const options = backup ? {...opts,timeoutMs:id === name ? remaining*2/3 : remaining} : opts;
      const usage = startUsage(id,operation,session);
      let status: "success" | "error" | "cancelled" = "cancelled";
      let emitted = false;
      try {
        if (operation === "json") {
          const result = await adapter.generateJSON(prompt,system,options,usage.report);
          status = "success";
          yield result;
        } else {
          for await (const chunk of adapter.streamText(prompt,system,options,usage.report)) {
            if (chunk) {
              emitted = true;
              usage.firstText();
            }
            yield chunk;
          }
          status = "success";
        }
        return;
      } catch (error) {
        status = "error";
        if (id !== name) throw new FallbackError(adapter.friendlyError(error));
        if (!backup || emitted || !transient(error)) throw error;
        firstError = error;
      } finally {
        await usage.finish(status);
      }
    }
  }

  return {
    name,
    chatBudget: (started:number) => primary.chatBudget?.(started),
    friendlyError: (error:unknown) => error instanceof FallbackError || error instanceof AiLimitError ? error.message : primary.friendlyError(error),
    async generateJSON<T = Record<string, unknown>>(prompt:string,system?:string,opts:GenOpts={}) {
      for await (const value of run("json",prompt,system,opts)) return value as T;
      throw new Error("Missing JSON response");
    },
    async *streamText(prompt:string,system?:string,opts:GenOpts={}) {
      for await (const chunk of run("stream",prompt,system,opts)) yield chunk as string;
    },
  };
}

const gateway = createGateway(process.env.LLM_PROVIDER, adapters, process.env.LLM_FALLBACK_PROVIDER);
export const { name: PROVIDER, chatBudget, generateJSON, streamText, friendlyError } = gateway;
