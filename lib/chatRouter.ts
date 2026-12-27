// Intent classification for the unified Chat. A cheap, fast (Haiku) call maps a
// free-text message to one capability mode. Slash-commands bypass it.

import { generateJSON, FAST_MODEL } from "./llm";
import type { ChatMode } from "./handlers";

export const MODES: ChatMode[] = [
  "memory",
  "foresight",
  "assumptions",
  "decisions",
  "capture",
  "smalltalk",
];

const SLASH: Record<string, ChatMode> = {
  "/memory": "memory",
  "/ask": "memory",
  "/foresight": "foresight",
  "/premortem": "foresight",
  "/assume": "assumptions",
  "/assumptions": "assumptions",
  "/decisions": "decisions",
  "/capture": "capture",
  "/note": "capture",
};

/**
 * If the message starts with a known slash-command, return {mode, text} with the
 * command stripped. Otherwise mode is null (caller should classify).
 */
export function parseSlash(message: string): { mode: ChatMode | null; text: string } {
  const m = message.match(/^(\/[a-z]+)\s*([\s\S]*)$/i);
  if (m) {
    const mode = SLASH[m[1].toLowerCase()];
    if (mode) return { mode, text: m[2].trim() || message };
  }
  return { mode: null, text: message };
}

// Only shortcut read-only lookups. Leave mixed requests to the model.
const recall = /^(?:why did we (?:choose|reject|decide|switch|use|migrate|adopt)|when (?:did we|are we (?:currently )?planning to)|what (?:technical )?(?:compromises|trade[- ]?offs) did we make|who (?:approved|decided|signed off on))\b/i;
const otherIntent = /\b(?:assumptions?|risks?|pre-?mortem|foresight|save|store|capture|remember|record this|write|list|propose|should|could|would)\b/i;

/**
 * Temporal intent of a memory question, decided by cheap rules (no model call).
 * It makes the current/historical/why distinction EXPLICIT so the memory
 * handler can act on it deterministically rather than hoping the model infers
 * it from a [SUPERSEDED] tag:
 * - "current"      -> answer with the live decision; the old source is stale.
 * - "historical"   -> the user asked what the policy USED to be; the old source
 *                     is the answer, clearly labelled as former.
 * - "why"          -> the user asked why it changed; give both plus the reason.
 * - "unspecified"  -> no temporal cue; default to current.
 */
export type TemporalIntent = "current" | "historical" | "why" | "unspecified";

const WHY = /\b(why|what changed|how come|reason(?:ing)? (?:for|behind)|what prompted)\b/i;
const HISTORICAL = /\b(previous(?:ly)?|used to|old|former(?:ly)?|originally|history|historical|at the time|back then|earlier|before(?: we| it| the)?|prior)\b/i;
const CURRENT = /\b(current(?:ly)?|now|latest|today|these days|right now|at present|as of (?:now|today)|up to date)\b/i;

export function classifyTemporalIntent(message: string): TemporalIntent {
  const m = message.toLowerCase();
  if (WHY.test(m)) return "why";
  if (HISTORICAL.test(m)) return "historical";
  if (CURRENT.test(m)) return "current";
  return "unspecified";
}

/** Classify ambiguous messages via a fast model. Defaults to memory. */
export async function classify(message: string): Promise<ChatMode> {
  if (recall.test(message.trim()) && !otherIntent.test(message)) return "memory";
  const prompt = `You route messages for "Tacit", an organizational-memory assistant. Classify the user's message into exactly ONE mode:
- "memory": a question about the company's past — decisions, history, incidents ("why did we…", "what happened with…", "who decided…").
- "foresight": the user describes or pastes a NEW proposal/plan/idea and wants risks / a pre-mortem before doing it.
- "assumptions": the user wants the hidden or load-bearing assumptions in a plan surfaced.
- "decisions": the user wants to browse the list of recorded decisions.
- "capture": the user wants to SAVE/store a note, doc, or transcript into memory.
- "smalltalk": greetings, "what can you do", or anything that doesn't fit above.

Message:
"""${message.slice(0, 2000)}"""

Return JSON only: {"mode":"<memory|foresight|assumptions|decisions|capture|smalltalk>"}`;

  try {
    const r = await generateJSON<{ mode?: string }>(prompt, undefined, {
      model: FAST_MODEL,
      timeoutMs: 8_000,
    });
    const m = String(r?.mode || "").toLowerCase() as ChatMode;
    return MODES.includes(m) ? m : "memory";
  } catch {
    return "memory";
  }
}
