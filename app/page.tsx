"use client";

import RecordBoundary from "@/components/RecordBoundary";

import { useCallback, useEffect, useRef, useState } from "react";
import StoneSlot from "@/components/StoneSlot";
import CitationText from "@/components/CitationText";
import ConnectJira from "@/components/ConnectJira";
import SourceReview from "@/components/SourceReview";
import { AssumptionCards, DecisionCards } from "@/components/ChatCards";
import { useSources, type SourceDoc } from "@/components/SourcesProvider";
import { useSession } from "@/components/SessionProvider";
import type { HistoryFlag } from "@/lib/sourceAudit";
import type { SourceReviewState } from "@/lib/sourceReviewAcknowledgments";
import { reviewTargetId } from "@/lib/reviewLinks";

interface Cards {
  type: "assumptions" | "decisions";
  items: unknown[];
}

interface Msg {
  id?: number;
  role: "user" | "assistant";
  mode?: string;
  content: string;
  status?: string;
  sources?: SourceDoc[] | null;
  cards?: Cards | null;
  sourceReview?: HistoryFlag[];
  sourceReviewState?: SourceReviewState | null;
}

interface Conversation {
  id: number;
  title: string | null;
}

const SUGGESTIONS = [
  {
    label: "Recall a decision",
    prompt: "What decisions has this project made recently, and why?",
  },
  {
    label: "Revisit an incident",
    prompt: "What did we learn from past incidents in this project?",
  },
  {
    label: "Surface assumptions",
    prompt: "What assumptions are behind our recent project decisions?",
  },
];

// Mode chips above the composer — prefill a starter, user edits then sends.
const MODE_CHIPS: { label: string; starter: string }[] = [
  { label: "Ask memory", starter: "" },
  { label: "Pre-mortem", starter: "Run a pre-mortem: " },
  { label: "Capture", starter: "Capture: " },
];

// Every capability Chat can auto-route to, grouped for the "Prompt ideas" panel.
const CATEGORY_STYLE: Record<string, string> = {
  Memory: "bg-info/12 text-info",
  Status: "bg-info/12 text-info",
  Codebase: "bg-note/12 text-note",
  Foresight: "bg-note/12 text-note",
  Assumptions: "bg-warning/12 text-warning",
  Decisions: "bg-success/12 text-success",
  Capture: "bg-success/12 text-success",
  General: "bg-hover text-ink",
};

const PROMPT_IDEAS: { category: string; prompt: string }[] = [
  { category: "Memory", prompt: "Why did we choose our current database?" },
  { category: "Memory", prompt: "What caused our last outage, and how do we prevent it?" },
  { category: "Memory", prompt: "What did we decide not to build, and why?" },
  { category: "Status", prompt: "What is blocked right now?" },
  { category: "Foresight", prompt: "Run a pre-mortem: move our background jobs to a new queue next month." },
  { category: "Assumptions", prompt: "Surface the assumptions in: we'll add real-time editing for everyone by Q4." },
  { category: "Decisions", prompt: "Show me the recorded decisions." },
  { category: "Capture", prompt: "Capture: we're delaying single sign-on until the first customer asks for it. Owner: Asha." },
  { category: "General", prompt: "What can you do?" },
];

// The shared sample is about NimbusPay, a made-up payments company.
const SAMPLE_SUGGESTIONS = [
  { label: "Why was the Partner Portal cancelled?", prompt: "Why was the Partner Portal cancelled?" },
  { label: "What caused the September outage?", prompt: "What caused the September 2024 payments outage?" },
  { label: "How should a new integration work?", prompt: "How should a new integration call an outside service?" },
];
const SAMPLE_IDEAS: { category: string; prompt: string }[] = [
  { category: "Memory", prompt: "Why did we pick Stripe over Razorpay?" },
  { category: "Memory", prompt: "Who changed the on-call rotation, and why?" },
  { category: "Foresight", prompt: "Run a pre-mortem: launch a Partner Marketplace with self-serve onboarding by Q1." },
  { category: "Decisions", prompt: "Show me the recorded decisions." },
];

function CategoryTag({ category }: { category: string }) {
  return (
    <span
      className={`shrink-0 rounded px-1.5 py-0.5 text-xs font-medium ${
        CATEGORY_STYLE[category] ?? CATEGORY_STYLE.General
      }`}
    >
      {category}
    </span>
  );
}

export default function ChatPage() {
  const { sample } = useSession();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const activeIdRef = useRef<number | null>(null);
  const answerAnchorRef = useRef<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showHints, setShowHints] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [historyError, setHistoryError] = useState(false);
  const [messageError, setMessageError] = useState(false);

  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  useEffect(() => {
    if (answerAnchorRef.current) {
      const target = document.getElementById(answerAnchorRef.current);
      if (target) {
        target.scrollIntoView({ block: "center" });
        target.focus({ preventScroll: true });
        answerAnchorRef.current = null;
        return;
      }
      if (!messages.length) return;
      answerAnchorRef.current = null;
    }
    // The start screen has nothing to follow, so it opens at its heading.
    scrollRef.current?.scrollTo({ top: messages.length ? scrollRef.current.scrollHeight : 0, behavior: "smooth" });
  }, [messages]);

  const loadConversations = useCallback(async () => {
    try {
      const response = await fetch("/api/conversations");
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!Array.isArray(data.conversations)) throw new Error();
      setConversations(data.conversations);
      setHistoryError(false);
      return data.conversations as Conversation[];
    } catch {
      setHistoryError(true);
      return [];
    }
  }, []);

  // Fetch the active conversation; keep polling while any message is streaming
  // (this is what makes an in-progress answer resume after a tab switch/reload).
  const refresh = useCallback(
    async (id: number) => {
      const d = await fetch(`/api/conversations/${id}`)
        .then((r) => r.ok ? r.json() : null)
        .catch(() => null);
      if (activeIdRef.current !== id) return;
      setMessageError(!Array.isArray(d?.messages));
      if (!Array.isArray(d?.messages)) return;
      setMessages(d.messages ?? []);
      if ((d.messages ?? []).some((m: Msg) => m.status === "streaming")) {
        if (pollRef.current) clearTimeout(pollRef.current);
        pollRef.current = setTimeout(() => refresh(id), 400);
      }
    },
    []
  );

  const openConversation = useCallback(
    (id: number, answerAnchor: string | null = null) => {
      if (pollRef.current) clearTimeout(pollRef.current);
      answerAnchorRef.current = answerAnchor;
      activeIdRef.current = id;
      setActiveId(id);
      setMessages([]);
      refresh(id);
    },
    [refresh]
  );

  // Start with a new chat unless a link names a conversation.
  useEffect(() => {
    (async () => {
      const conversationId = Number(new URLSearchParams(window.location.search).get("conversation"));
      if (Number.isSafeInteger(conversationId) && conversationId > 0) {
        const anchor = reviewTargetId(window.location.search, window.location.hash, "answer");
        openConversation(conversationId, anchor);
      }
      await loadConversations();
    })();
    return () => {
      if (pollRef.current) clearTimeout(pollRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function newChat() {
    window.history.replaceState(null, "", "/");
    setMessageError(false);
    if (pollRef.current) clearTimeout(pollRef.current);
    activeIdRef.current = null;
    answerAnchorRef.current = null;
    setActiveId(null);
    setMessages([]);
  }

  async function send(text: string) {
    const q = text.trim();
    if (!q || sending) return;
    setInput("");
    setSending(true);
    // Optimistic echo.
    setMessages((m) => [
      ...m,
      { role: "user", content: q },
      { role: "assistant", content: "", status: "streaming" },
    ]);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: q, conversationId: activeIdRef.current }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Request failed" }));
        setMessages((m) => {
          const c = [...m];
          for (let i = c.length - 1; i >= 0; i--)
            if (c[i].role === "assistant") {
              c[i] = { ...c[i], content: `⚠ ${err.error ?? "Request failed"}`, status: "error" };
              break;
            }
          return c;
        });
        return;
      }
      const { conversationId } = await res.json();
      if (activeIdRef.current == null) {
        activeIdRef.current = conversationId;
        window.history.replaceState(null, "", "/?conversation=" + conversationId);
        setActiveId(conversationId);
        loadConversations();
      } else {
        loadConversations();
      }
      refresh(conversationId);
    } catch (e) {
      setMessages((m) => [...m, { role: "assistant", content: `⚠ ${(e as Error).message}`, status: "error" }]);
    } finally {
      setSending(false);
    }
  }

  const empty = messages.length === 0;
  const streaming = messages.some((m) => m.status === "streaming");

  return (
    <div className="chat-layout" data-empty={empty ? "" : undefined}>
      <StoneSlot key={empty ? "new" : "talk"} className={empty ? "stone-chat" : "stone-talk"} pace={streaming || sending ? 9 : 1} />
      {/* Conversation list */}
      <aside id="chat-history" aria-label="Conversation history" className="chat-history" data-open={showHistory}>
        <div className="chat-history-top">
          <span>History</span>
          <button
            onClick={() => { newChat(); setShowHistory(false); }}
            className="chat-utility"
          >
            + New chat
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-2 pb-3">
          {conversations.length === 0 ? (
            <p className="px-2 py-3 text-xs text-muted">No conversations yet.</p>
          ) : (
            conversations.map((c) => (
              <button
                key={c.id}
                onClick={() => {
                  // Keep reloads on this thread and discard any previous answer anchor.
                  window.history.replaceState(null, "", "/?conversation=" + c.id);
                  openConversation(c.id);
                  setShowHistory(false);
                }}
                aria-current={c.id === activeId ? "true" : undefined}
                className={`mb-1 block w-full truncate rounded-lg px-3 py-2 text-left text-sm ${
                  c.id === activeId
                    ? "bg-surface text-foreground"
                    : "text-ink hover:bg-hover"
                }`}
                title={c.title ?? "Untitled"}
              >
                {c.title || "Untitled"}
              </button>
            ))
          )}
        </div>
      </aside>

      {/* Chat thread */}
      <div className="chat-stage">
        <div className="chat-stage-top">
          {empty ? <span className="chat-stage-label">Chat</span> : <h1 className="chat-stage-label">Chat</h1>}
          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowHints((s) => !s)}
              aria-expanded={showHints}
              className="chat-utility"
            >
              Prompt ideas
            </button>
            <button
              onClick={() => setShowHistory((open) => !open)}
              aria-expanded={showHistory}
              aria-controls="chat-history"
              className="chat-utility chat-history-toggle"
            >
              {showHistory ? "Close history" : "History"}
            </button>
          </div>
        </div>

        <div ref={scrollRef} className="chat-scroll">
          {historyError && <p role="alert">Could not load conversations. Reload to try again.</p>}
          {messageError && <p role="alert">Could not load this conversation. Reload to try again.</p>}
          {empty ? (
            <div className="chat-welcome">
              <h1 className="chat-question">What does your project remember?</h1>
              <p className="page-lede">Ask about decisions, incidents and history. Every answer links back to where it came from.</p>
              <div className="chat-suggestions">
                {(sample ? SAMPLE_SUGGESTIONS : SUGGESTIONS).map((s) => (
                  <button
                    key={s.label}
                    onClick={() => send(s.prompt)}
                    className="chat-suggestion"
                  >
                    <span>{s.label}</span>
                    <span aria-hidden="true">↗</span>
                  </button>
                ))}
              </div>
              {!sample && <div className="mt-4"><ConnectJira /></div>}
            </div>
          ) : (
            messages.map((m, i) => (
              <RecordBoundary key={m.id ?? `tmp-${i}`} label="message">
                <MessageView
                  msg={m}
                  streaming={m.role === "assistant" && m.status === "streaming"}
                />
              </RecordBoundary>
            ))
          )}
        </div>

        {showHints && (
          <div className="mx-6 mb-2 max-h-[45vh] overflow-y-auto rounded-xl border border-line-strong bg-surface p-3 shadow-2xl">
            <div className="mb-2 flex items-center justify-between">
              <p className="text-xs font-medium text-foreground">Prompt ideas</p>
              <button
                onClick={() => setShowHints(false)}
                className="text-xs text-muted hover:text-ink"
              >
                Close
              </button>
            </div>
            <div className="space-y-1.5">
              {(sample ? SAMPLE_IDEAS : PROMPT_IDEAS).map((p) => (
                <button
                  key={p.prompt}
                  onClick={() => {
                    setShowHints(false);
                    send(p.prompt);
                  }}
                  className="flex w-full items-start gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-left hover:border-accent-line hover:bg-hover"
                >
                  <CategoryTag category={p.category} />
                  <span className="text-sm text-ink">{p.prompt}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="chat-compose-area">
          <div className="chat-modes">
            {MODE_CHIPS.filter(c => !sample || c.label !== "Capture").map((c) => (
              <button
                key={c.label}
                onClick={() => setInput(c.starter)}
                className="chat-utility"
              >
                {c.label}
              </button>
            ))}
          </div>
          <div className="chat-composer">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send(input);
                }
              }}
              rows={1}
              aria-label="Message Tacit"
              placeholder="Ask about your project…"
              className="max-h-40 min-w-0 flex-1 resize-none border-none bg-transparent py-2 text-sm text-foreground placeholder:text-muted focus:outline-none"
            />
            <button
              onClick={() => send(input)}
              disabled={sending || !input.trim()}
              className="chat-send"
              aria-label="Send"
            >
              {sending ? "…" : "↑"}
            </button>
          </div>
          <p className="chat-compose-note">
            {streaming
              ? "generating… keeps running if you switch tabs"
              : "Enter to send · Shift + Enter for a new line"}
          </p>
        </div>
      </div>
    </div>
  );
}

function MessageView({ msg, streaming }: { msg: Msg; streaming: boolean }) {
  const { project } = useSession();
  const { openDocument } = useSources();
  function openSource(source: SourceDoc) {
    if (project && source.content != null && !source.unavailable_reason) openDocument(source, project.id);
  }
  if (msg.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl whitespace-pre-wrap break-words rounded-br-sm bg-hover px-4 py-2.5 text-sm text-foreground">
          {msg.content}
        </div>
      </div>
    );
  }

  return (
    <div
      id={msg.id === undefined ? undefined : `answer-${msg.id}`}
      tabIndex={msg.id === undefined ? undefined : -1}
      className="flex gap-3.5 rounded-xl focus:outline-1 focus:outline-offset-4 focus:outline-accent"
    >
      <div className="min-w-0 flex-1 space-y-3.5">
        {msg.mode && (
          <div className="text-xs font-bold text-foreground">{msg.mode}</div>
        )}
        <div className="text-sm leading-[1.7] text-foreground">
          {msg.content ? (
            <CitationText text={msg.content} streaming={streaming} sources={msg.sources} onOpen={openSource} />
          ) : (
            <span className="animate-pulse text-muted">Thinking…</span>
          )}
        </div>

        {msg.cards?.type === "assumptions" && (
          <AssumptionCards items={msg.cards.items} />
        )}
        {msg.cards?.type === "decisions" && (
          <DecisionCards items={msg.cards.items} />
        )}

        <SourceReview
          key={`${msg.id ?? ""}:${msg.sourceReviewState?.version ?? ""}`}
          flags={msg.sourceReview}
          record="answer"
          recordId={msg.id}
          state={msg.sourceReviewState}
        />

        {msg.sources && msg.sources.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {msg.sources.map((s, i) => (
              <button
                key={`${i}:${s.document_id ?? s.source_id}`}
                type="button"
                onClick={() => openSource(s)}
                disabled={!!s.unavailable_reason || s.content == null}
                className="flex items-center gap-2 rounded-full border border-line-strong bg-surface py-1.5 pl-1.5 pr-3 text-xs font-medium text-ink transition-colors enabled:hover:border-accent-line enabled:hover:text-foreground disabled:opacity-60"
                title={s.unavailable_reason ?? s.title ?? "View saved source"}
              >
                <span className="flex h-[17px] w-[17px] items-center justify-center rounded-[5px] bg-accent-soft font-mono text-xs text-accent">
                  {i + 1}
                </span>
                <span className="max-w-[220px] truncate">{s.title ?? s.source_id}</span>
                {s.unavailable_reason && <span className="text-ink">Unavailable</span>}
                {s.linked_jira_key && (
                  <span className="font-mono text-xs text-muted">{s.linked_jira_key}</span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
