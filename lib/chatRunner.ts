// Persistent, resumable chat turns. A turn runs in the BACKGROUND (decoupled
// from the HTTP request): the assistant message is inserted as 'streaming' and
// its content is written to the DB incrementally as the model generates. The
// client renders/reconnects by polling the conversation, so an in-progress
// answer keeps generating and stays visible across tab switches / reloads.

import { citeClaims } from "./claimCitations";
import { liveDb } from "./workspaceDb";
import { streamText, friendlyError, chatBudget } from "./llm";
import { streamWithTiming, type StreamTiming } from "./genTiming";
import { classify, parseSlash, MODES } from "./chatRouter";
import {
  runMemory,
  runForesight,
  runAssumptions,
  runDecisions,
  runCapture,
  runSmalltalk,
  type ChatMode,
  type HandlerResult,
  type Session,
} from "./handlers";

export interface StartedTurn {
  conversationId: number;
  assistantMessageId: number;
  mode: ChatMode;
  /** Settles when the answer is saved. It never rejects. */
  done: Promise<void>;
}

/** Resolve mode, persist the user + placeholder assistant rows, kick off gen. */
export async function startChatTurn(opts: {
  conversationId: number | null;
  message: string;
  forcedMode?: string;
  title?: string;
  jiraKey?: string | null;
  session: Session;
  /** The shared sample. Chat answers, and saves nothing to the project. */
  readOnly?: boolean;
}): Promise<StartedTurn> {
  const db = liveDb();
  const { message, session } = opts;
  const started = performance.now();

  const slash = parseSlash(message);
  const text = slash.text;
  let mode: ChatMode;
  if (opts.forcedMode && MODES.includes(opts.forcedMode as ChatMode))
    mode = opts.forcedMode as ChatMode;
  else if (slash.mode) mode = slash.mode;
  else mode = await classify(text);
  const routed = performance.now();

  const project=session.projectId;
  if(project===null) throw Error("No active project");
  const {conversationId,assistantMessageId}=await db.beginTurn(session,opts.conversationId,mode,message);

  // Generation continues regardless of the HTTP request.
  const done = generate(assistantMessageId, mode, text, opts.title, opts.jiraKey, session, started, routed, !!opts.readOnly).catch(
    async (e) => {
      try {
        await db.update(project,assistantMessageId,{error:"\n\n⚠ "+friendlyError(e)});
      } catch {
        console.warn("Could not persist chat failure");
      }
    }
  );

  return { conversationId, assistantMessageId, mode, done };
}

async function generate(
  msgId: number,
  mode: ChatMode,
  text: string,
  title: string | undefined,
  jiraKey: string | null | undefined,
  session: Session,
  started: number,
  routed: number,
  readOnly: boolean
): Promise<void> {
  const db = liveDb();

  // Charge routing and persistence to the same turn, even though generation
  // starts in the background. Local capture and decision listing do no inference.
  const budget = chatBudget(started);
  const prepare = (work: () => Promise<HandlerResult>) => budget ? budget.wait(work) : work();
  let result: HandlerResult;
  if (readOnly && (mode === "capture" || mode === "assumptions")) result = { mode, staticText:
    "This sample is shared, so nothing can be saved to it. Create your own project to capture decisions and check plans." };
  else switch (mode) {
    case "memory":
      result = await prepare(() => runMemory(text, session));
      break;
    case "foresight":
      result = await prepare(() => runForesight(text, session));
      break;
    case "assumptions":
      result = await runAssumptions(text, session, title, budget?.remaining());
      break;
    case "decisions":
      result = await runDecisions(session);
      break;
    case "capture":
      result = await runCapture(text, session, title ?? undefined, jiraKey);
      break;
    default:
      result = await runSmalltalk(text);
  }

  // Persist sources/cards early so citation chips + cards render immediately.
  const meta = JSON.stringify({
    sources: result.sources ?? null,
    cards: result.cards ?? null,
  });
  const project=session.projectId;
  if(project===null) throw Error("No active project");
  await db.update(project,msgId,{mode:result.mode,meta});

  const prepared = performance.now();
  let firstText: number | undefined;
  let providerTiming: StreamTiming | undefined;
  let full = "";
  const flush = () => db.update(project,msgId,{content:full});

  if (result.staticText != null) {
    full = result.staticText;
  } else if (result.prompt) {
    let last = 0;
    try {
      const raw = streamText(result.prompt, result.system, { timeoutMs: budget?.remaining() });
      const providerStart = performance.now();
      let rawFirst: number | null = null;
      async function* timedChunks() {
        for await (const chunk of raw) {
          if (chunk) rawFirst ??= Math.round(performance.now() - providerStart);
          yield chunk;
        }
      }
      // Check the claim before any browser poll can see or save its citation.
      providerTiming = await streamWithTiming(
        result.mode === "memory"
          ? citeClaims(timedChunks(), result.citationPairs ?? [], result.sources?.map(s => s.source_id ?? String(s.document_id)))
          : timedChunks(),
        async (chunk) => {
          if (chunk) firstText ??= performance.now();
          full += chunk;
          const now = Date.now();
          if (now - last > 250) {
            last = now;
            await flush();
          }
        }
      );
      providerTiming.firstTokenMs = rawFirst;
    } catch (e) {
      await flush();
      throw e; // startChatTurn records the failure once, with status 'error'.
    }
  }

  await db.update(project,msgId,{content:full,done:true});
  if (process.env.NODE_ENV === "development" || process.env.EVAL_CHAT === "1") {
    console.info("[tacit] chat", {
      mode, routeMs: Math.round(routed - started),
      prepareMs: Math.round(prepared - routed),
      firstTextMs: firstText == null ? null : Math.round(firstText - started),
      providerFirstTokenMs: providerTiming?.firstTokenMs ?? null,
      providerTotalMs: providerTiming?.totalMs ?? null,
      totalMs: Math.round(performance.now() - started),
    });
  }
}
