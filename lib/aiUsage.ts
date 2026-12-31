import { AsyncLocalStorage } from "node:async_hooks";
import { getSession, type Session } from "./session";
import { operationsDb } from "./workspaceDb";

interface Usage {
  model?: string;
  attempts?: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  costUsd?: number;
  cached?: boolean;
}

export type ReportUsage = (snapshot: Usage) => void;

function valid(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function count(value?: number) {
  return valid(value) && Number.isSafeInteger(value) ? value : null;
}

function estimate(provider: string, usage: Usage) {
  const {model, inputTokens, outputTokens, totalTokens} = usage;
  if (!model || usage.cached || inputTokens == null || outputTokens == null ||
      count(inputTokens) === null || count(outputTokens) === null ||
      (totalTokens != null && inputTokens + outputTokens !== totalTokens)) return null;
  try {
    const rates = JSON.parse(process.env.LLM_PRICES_USD_PER_MILLION ?? "{}")[provider+":"+model];
    if (!valid(rates?.input) || !valid(rates?.output)) return null;
    const usd = (rates.input * inputTokens + rates.output * outputTokens) / 1_000_000;
    return valid(usd) ? usd : null;
  } catch {
    return null;
  }
}

// Chat writes its answer after the response, when Next.js no longer lets anyone
// read the cookie. The person who asked is remembered for that work instead.
const asking = new AsyncLocalStorage<Session>();
export const askingAs = <T>(session: Session, work: () => T) => asking.run(session, work);

// Capture attribution before the model starts. An account can switch projects
// during a long generation. Without a verified session, never guess a project.
export async function usageSession() {
  const known = asking.getStore();
  if (known) return known;
  try { return await getSession({ sample: true }); } catch { return null; }
}

export function startUsage(provider: string, operation: "json" | "stream",
  session: Awaited<ReturnType<typeof usageSession>>) {
  const started = performance.now();
  let first: number | null = null;
  let usage: Usage = {};
  const report: ReportUsage = snapshot => {
    // Providers send cumulative snapshots, not increments.
    usage = {...usage,...snapshot};
  };
  return {
    report,
    firstText() { first ??= performance.now() - started; },
    async finish(status: "success" | "error" | "cancelled") {
      const duration = performance.now() - started;
      const reported = valid(usage.costUsd);
      const cost = reported ? usage.costUsd : estimate(provider,usage);
      const metrics = {
        provider, model: usage.model ?? null, operation, status,
        attempts: count(usage.attempts) ?? 1,
        input_tokens: count(usage.inputTokens),
        output_tokens: count(usage.outputTokens),
        total_tokens: count(usage.totalTokens),
        first_text_ms: first, duration_ms: duration,
        cost_usd: cost ?? null,
        cost_source: reported ? "reported" : cost == null ? null : "estimated",
      };
      if (!session?.teamId || !session.memberId || !session.projectId) {
        console.info("[tacit] unscoped AI usage",metrics);
        return;
      }
      try {
        if(!await operationsDb().record(session.teamId,session.projectId,metrics)) throw Error("Invalid usage scope");
      } catch {
        console.warn("[tacit] could not persist AI usage");
      }
    },
  };
}
