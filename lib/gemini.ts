import type { ReportUsage } from "./aiUsage";
import { setTimeout as sleep } from "node:timers/promises";
import { CHAT_BUDGET_MS, GeminiBudget } from "./geminiBudget";
import {
  GoogleGenerativeAI,
  HarmCategory,
  HarmBlockThreshold,
} from "@google/generative-ai";

// Model is configurable via .env.local (GEMINI_MODEL=...). Defaults to
// Gemini 3.1 Flash-Lite.
const MODEL_NAME = process.env.GEMINI_MODEL || "gemini-3.1-flash-lite";

// Only real categories are accepted by safety_settings. HARM_CATEGORY_UNSPECIFIED
// is rejected with a 400, so we set explicit ones.
const safetySettings = [
  { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_NONE },
  { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_NONE },
  { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_NONE },
  { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_NONE },
];

const API_KEY = process.env.GOOGLE_API_KEY || "";

function assertKey() {
  if (!API_KEY) {
    throw new Error(
      "GOOGLE_API_KEY is not set. Add it to .env.local (a Gemini key from https://aistudio.google.com/apikey), then restart the dev server."
    );
  }
}

const genAI = new GoogleGenerativeAI(API_KEY);

export const model = genAI.getGenerativeModel({
  model: MODEL_NAME,
  safetySettings,
});

/**
 * Turn a raw Gemini/SDK error into a single, human-readable line.
 * Keeps the ugly JSON quota payloads out of the UI.
 */
export function friendlyGeminiError(err: unknown): string {
  if (isUnavailable(err)) return "Gemini is temporarily unavailable. Please try again shortly.";
  const msg = String((err as Error)?.message ?? err);
  if (/^Gemini (stream|request) timed out$/.test(msg)) return "Gemini timed out. Please try again.";

  if (/429|Too Many Requests|quota|RESOURCE_EXHAUSTED/i.test(msg)) {
    const retry = msg.match(/retry in ([\d.]+)s/i)?.[1];
    const zeroLimit = /limit:\s*0/i.test(msg);
    const base = zeroLimit
      ? `Gemini quota is 0 for "${MODEL_NAME}" on this API key's project — the free tier isn't enabled for this model.`
      : `Gemini rate limit / quota exceeded for "${MODEL_NAME}".`;
    const retryHint = retry ? ` Retry in ~${Math.ceil(Number(retry))}s.` : "";
    return `${base}${retryHint} Fixes: set GEMINI_MODEL in .env.local to a model with quota, use an AI Studio key that has free-tier quota, or enable billing. Docs: https://ai.google.dev/gemini-api/docs/rate-limits`;
  }
  if (/API key not valid|API_KEY_INVALID|unregistered callers|permission|403/i.test(msg)) {
    return `Gemini rejected the API key. Use a valid key from https://aistudio.google.com/apikey in .env.local and restart the dev server.`;
  }
  if (/404|not found|is not found for API version/i.test(msg)) {
    return `Model "${MODEL_NAME}" was not found for your API version/key. Set GEMINI_MODEL in .env.local to an available model (e.g. gemini-2.5-flash).`;
  }
  if (/GOOGLE_API_KEY is not set/i.test(msg)) return msg;
  return `Gemini error: ${msg.slice(0, 300)}`;
}

function recordTokens(meta: import("@google/generative-ai").UsageMetadata & {
  thoughtsTokenCount?: number;
} | undefined, report?: ReportUsage) {
  if (!meta || !report) return;
  report({
    inputTokens: meta.promptTokenCount,
    outputTokens: meta.candidatesTokenCount == null ? undefined :
      meta.candidatesTokenCount + (meta.thoughtsTokenCount ?? 0),
    totalTokens: meta.totalTokenCount,
    cached: !!meta.cachedContentTokenCount,
  });
}

function isUnavailable(error: unknown) {
  return (error as { status?: number } | null)?.status === 503;
}

// Retry the provider call only. Never replay application writes or emitted chunks.
async function* retryGemini(
  timeoutMs: number,
  report: ReportUsage | undefined,
  request: (signal: AbortSignal) => AsyncGenerator<string>
) {
  const budget = new GeminiBudget(timeoutMs);
  for (let attempt = 0; ; attempt++) {
    report?.({ model: MODEL_NAME, attempts: attempt + 1 });
    const controller = new AbortController();
    let emitted = false;
    try {
      if (process.env.EVAL_CHAT === "1") console.info("[tacit] Gemini attempt", attempt + 1);
      const chunks = request(controller.signal);
      while (true) {
        const next = await budget.wait(() => chunks.next(), () => controller.abort());
        if (next.done) return;
        if (!next.value) continue;
        emitted = true;
        yield next.value;
      }
    } catch (error) {
      if (emitted || !isUnavailable(error) || attempt >= 2) throw error;
    } finally {
      controller.abort();
    }
    // Exponential backoff plus jitter spreads retries during an outage.
    const delay = 300 * 2 ** attempt + Math.floor(Math.random() * 150);
    if (delay >= budget.remaining()) throw new Error("Gemini request timed out");
    await sleep(delay);
  }
}

export async function* streamText(prompt: string, systemInstruction?: string, timeoutMs = CHAT_BUDGET_MS, report?: ReportUsage) {
  assertKey();
  yield* retryGemini(timeoutMs, report, async function* (signal) {
    const chat = model.startChat({
      // startChat sends this as it is, and Gemini refuses plain text here with a 400.
      systemInstruction: systemInstruction ? { role: "system", parts: [{ text: systemInstruction }] } : undefined,
      generationConfig: { temperature: 0.3, topP: 0.95, topK: 40, maxOutputTokens: 2048 },
    });
    const result = await chat.sendMessageStream(prompt, { signal });
    for await (const chunk of result.stream) {
      recordTokens(chunk.usageMetadata, report);
      const text = chunk.text();
      if (text) yield text;
    }
  });
}

/** Standalone extraction keeps its own budget. Chat can supply a shorter one. */
export async function generateJSON<T = Record<string, unknown>>(
  prompt: string,
  systemInstruction?: string,
  timeoutMs = 60_000,
  report?: ReportUsage
): Promise<T> {
  assertKey();
  let text = "";
  for await (const value of retryGemini(timeoutMs, report, async function* (signal) {
    const response = await model.generateContent({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      systemInstruction,
      generationConfig: {
        temperature: 0.2, topP: 0.95, topK: 40, maxOutputTokens: 2048,
        responseMimeType: "application/json",
      },
    }, { signal });
    recordTokens(response.response.usageMetadata, report);
    yield response.response.text();
  })) text = value;
  try {
    return JSON.parse(text);
  } catch {
    const cleaned = text.replace(/```json\n?|\n?```/g, "").trim();
    return JSON.parse(cleaned);
  }
}
