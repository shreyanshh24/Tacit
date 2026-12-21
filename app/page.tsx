"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import CitationText from "@/components/CitationText";
import ConnectJira from "@/components/ConnectJira";
import SourceReview from "@/components/SourceReview";
import DecisionSources from "@/components/DecisionSources";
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

const EXAMPLES = [
  "Why did we kill the App Marketplace?",
  "What caused the September sync outage and how do we prevent it?",
  "Run a pre-mortem: launch a self-serve AI Agent Marketplace where partners publish plugins on our public API, no manual review.",
  "Show me the recorded decisions.",
];

// Empty-state suggestion cards (tag + prompt), styled after the product design.
const SUGGESTIONS: { tag: string; tagCls: string; label: string }[] = [
  {
    tag: "Remembered",
    tagCls: "bg-amber-400/15 text-amber-300",
    label: "Why did we kill the App Marketplace?",
  },
  {
    tag: "Pre-mortem",
    tagCls: "bg-fuchsia-500/15 text-fuchsia-300",
    label:
      "Run a pre-mortem: launch a self-serve AI Agent Marketplace where partners publish plugins on our public API, no manual review.",
  },
  {
    tag: "Decisions",
    tagCls: "bg-emerald-500/15 text-emerald-300",
    label: "Show me the recorded decisions.",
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
  Memory: "bg-sky-500/15 text-sky-300",
  Status: "bg-indigo-500/15 text-indigo-300",
  Codebase: "bg-violet-500/15 text-violet-300",
  Foresight: "bg-fuchsia-500/15 text-fuchsia-300",
  Assumptions: "bg-amber-500/15 text-amber-300",
  Decisions: "bg-emerald-500/15 text-emerald-300",
  Capture: "bg-teal-500/15 text-teal-300",
  General: "bg-white/10 text-neutral-300",
};

const PROMPT_IDEAS: { category: string; prompt: string }[] = [
  { category: "Memory", prompt: "Why did we kill the App Marketplace?" },
  { category: "Memory", prompt: "What caused the September sync outage and how do we prevent it?" },
  { category: "Memory", prompt: "Why did we choose PostgreSQL over MongoDB?" },
  { category: "Status", prompt: "What happened with the contacts & accounts work (CRM360-22)?" },
  { category: "Status", prompt: "Do you think CRM360-24 (two-way email sync) is resolved?" },
  { category: "Status", prompt: "What's blocking the deal pipeline feature right now?" },
  { category: "Codebase", prompt: "How does multi-tenancy isolation work in CRM360?" },
  { category: "Codebase", prompt: "What's the async job queue design and why was it added?" },
  { category: "Codebase", prompt: "What's the design of the AI agent marketplace feature branch?" },
  { category: "Foresight", prompt: "Run a pre-mortem: launch a self-serve AI Agent Marketplace where partners publish plugins on our public API, with no manual review." },
  { category: "Foresight", prompt: "Pre-mortem: ship a CSV export that includes every field by default." },
  { category: "Assumptions", prompt: "Surface the assumptions in: we'll add real-time collaborative record editing for all tenants by Q4." },
  { category: "Decisions", prompt: "Show me the recorded decisions." },
  { category: "Capture", prompt: "Capture: we're deferring Outlook email sync until IT approves the app registration. Owner: Deepa." },
  { category: "General", prompt: "What can you do?" },
];

function CategoryTag({ category }: { category: string }) {
  return (
    <span
      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
        CATEGORY_STYLE[category] ?? CATEGORY_STYLE.General
      }`}
    >
      {category}
    </span>
  );
}

export default function ChatPage() {
  const { project } = useSession();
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
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages]);

  const loadConversations = useCallback(async () => {
    const d = await fetch("/api/conversations").then((r) => r.json());
    const list: Conversation[] = d.conversations ?? [];
    setConversations(list);
    return list;
  }, []);

  // Fetch the active conversation; keep polling while any message is streaming
  // (this is what makes an in-progress answer resume after a tab switch/reload).
  const refresh = useCallback(
    async (id: number) => {
      const d = await fetch(`/api/conversations/${id}`)
        .then((r) => r.json())
        .catch(() => null);
      if (!d || activeIdRef.current !== id) return;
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

  // Open the linked conversation when arriving from Needs Review.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const conversationId = Number(new URLSearchParams(window.location.search).get("conversation"));
      if (Number.isSafeInteger(conversationId) && conversationId > 0) {
        const anchor = reviewTargetId(window.location.search, window.location.hash, "answer");
        openConversation(conversationId, anchor);
        await loadConversations();
        return;
      }
      const list = await loadConversations();
      if (!cancelled && list[0]) openConversation(list[0].id);
    })();
    return () => {
      cancelled = true;
      if (pollRef.current) clearTimeout(pollRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function newChat() {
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
    <div className="flex h-[calc(100vh-3.5rem)] w-full">
      {/* Conversation list */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-white/[0.06] md:flex">
        <div className="p-3">
          <button
            onClick={newChat}
            className="w-full rounded-lg bg-amber-400 px-3 py-2 text-sm font-medium text-[#0a0a0c]"
          >
            + New chat
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-2 pb-3">
          {conversations.length === 0 ? (
            <p className="px-2 py-3 text-[12px] text-neutral-600">No conversations yet.</p>
          ) : (
            conversations.map((c) => (
              <button
                key={c.id}
                onClick={() => openConversation(c.id)}
                className={`mb-1 block w-full truncate rounded-lg px-3 py-2 text-left text-[13px] ${
                  c.id === activeId
                    ? "bg-white/[0.06] text-neutral-100"
                    : "text-neutral-400 hover:bg-white/[0.04]"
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
      <div className="mx-auto flex h-full w-full max-w-3xl flex-col">
        <div className="flex items-center justify-between px-6 pt-6">
          <div>
            <h1 className="text-lg font-semibold text-white">Chat</h1>
            <p className="text-xs text-neutral-500">
              Ask, analyze, and capture — {project?.name ?? "this project"}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowHints((s) => !s)}
              className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-neutral-300 hover:bg-white/5"
            >
              💡 Prompt ideas
            </button>
            <button
              onClick={newChat}
              className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-neutral-300 hover:bg-white/5 md:hidden"
            >
              + New
            </button>
          </div>
        </div>

        <div ref={scrollRef} className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {empty ? (
            <div className="mx-auto max-w-xl pt-10">
              <p className="mb-3 text-[11px] font-bold uppercase tracking-[0.18em] text-amber-400">
                Organizational memory
              </p>
              <h1 className="text-[2rem] font-extrabold leading-[1.12] tracking-tight text-white">
                Ask the team what it already knows.
              </h1>
              <p className="mt-3 text-[15px] leading-relaxed text-neutral-400">
                Every ticket, doc, transcript and commit in{" "}
                {project?.name ?? "this project"} is in memory. Answers come back with the
                full decision trail attached.
              </p>
              <div className="mt-7 grid gap-2.5">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s.label}
                    onClick={() => send(s.label)}
                    className="group flex items-center gap-3.5 rounded-2xl border border-white/[0.08] bg-white/[0.02] px-4 py-4 text-left transition-all hover:-translate-y-px hover:border-amber-400/40"
                  >
                    <span
                      className={`shrink-0 rounded-md px-2 py-1 text-[10px] font-bold uppercase tracking-[0.1em] ${s.tagCls}`}
                    >
                      {s.tag}
                    </span>
                    <span className="flex-1 text-[14px] text-neutral-200">{s.label}</span>
                    <span className="text-[15px] text-neutral-600 group-hover:text-amber-400">↵</span>
                  </button>
                ))}
              </div>
              <div className="mt-6">
                <ConnectJira />
              </div>
            </div>
          ) : (
            messages.map((m, i) => (
              <MessageView
                key={m.id ?? `tmp-${i}`}
                msg={m}
                streaming={m.role === "assistant" && m.status === "streaming"}
              />
            ))
          )}
        </div>

        {showHints && (
          <div className="mx-6 mb-2 max-h-[45vh] overflow-y-auto rounded-xl border border-white/10 bg-[#0d0d10] p-3 shadow-2xl">
            <div className="mb-2 flex items-center justify-between">
              <p className="text-[12px] font-medium text-neutral-200">
                Prompt ideas — chat auto-routes each to the right capability
              </p>
              <button
                onClick={() => setShowHints(false)}
                className="text-[11px] text-neutral-500 hover:text-neutral-300"
              >
                Close
              </button>
            </div>
            <div className="space-y-1.5">
              {PROMPT_IDEAS.map((p) => (
                <button
                  key={p.prompt}
                  onClick={() => {
                    setShowHints(false);
                    send(p.prompt);
                  }}
                  className="flex w-full items-start gap-2 rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-2 text-left hover:border-amber-400/30 hover:bg-white/[0.04]"
                >
                  <CategoryTag category={p.category} />
                  <span className="text-[13px] text-neutral-300">{p.prompt}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="px-6 pb-5 pt-1">
          <div className="mb-2.5 flex gap-1.5">
            {MODE_CHIPS.map((c) => (
              <button
                key={c.label}
                onClick={() => setInput(c.starter)}
                className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5 text-[11.5px] font-bold text-neutral-300 transition-colors hover:border-amber-400/40 hover:text-amber-200"
              >
                {c.label}
              </button>
            ))}
          </div>
          <div className="flex items-end gap-2.5 rounded-[18px] border border-white/[0.12] bg-white/[0.03] py-2.5 pl-4 pr-2.5 shadow-2xl shadow-black/30 transition-colors focus-within:border-amber-400/40">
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
              placeholder="Ask a question, paste a plan, or type / for a command…"
              className="max-h-40 flex-1 resize-none border-none bg-transparent py-1.5 text-[14.5px] text-neutral-100 placeholder:text-neutral-600 focus:outline-none"
            />
            <button
              onClick={() => send(input)}
              disabled={sending || !input.trim()}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-400 text-[15px] font-extrabold text-[#14100a] shadow-[0_0_20px_rgba(251,191,36,0.3)] transition-opacity disabled:opacity-40"
              title="Send"
            >
              {sending ? "…" : "↑"}
            </button>
          </div>
          <p className="mt-2 text-center font-mono text-[10.5px] text-neutral-600">
            {streaming
              ? "generating… keeps running if you switch tabs"
              : `answers cite sources · memory scoped to ${project?.name ?? "this project"}`}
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
        <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-amber-400/[0.12] px-4 py-2.5 text-sm text-amber-50">
          {msg.content}
        </div>
      </div>
    );
  }

  return (
    <div
      id={msg.id === undefined ? undefined : `answer-${msg.id}`}
      tabIndex={msg.id === undefined ? undefined : -1}
      className="flex gap-3.5 rounded-xl focus:outline-1 focus:outline-offset-4 focus:outline-amber-400/40"
    >
      <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[9px] bg-gradient-to-br from-amber-300 to-amber-600 text-[13px] font-extrabold text-[#14100a] shadow-[0_0_16px_rgba(251,191,36,0.35)]">
        T
      </div>
      <div className="min-w-0 flex-1 space-y-3.5">
        {msg.mode && (
          <div className="text-[12px] font-bold text-neutral-100">{msg.mode}</div>
        )}
        <div className="text-[15px] leading-[1.7] text-neutral-200">
          {msg.content ? (
            <CitationText text={msg.content} streaming={streaming} sources={msg.sources} onOpen={openSource} />
          ) : (
            <span className="animate-pulse text-neutral-500">Thinking…</span>
          )}
        </div>

        {msg.cards?.type === "assumptions" && (
          <AssumptionCards items={msg.cards.items as AssumptionItem[]} />
        )}
        {msg.cards?.type === "decisions" && (
          <DecisionCards items={msg.cards.items as DecisionItem[]} />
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
                className="flex items-center gap-2 rounded-full border border-white/[0.1] bg-white/[0.03] py-1.5 pl-1.5 pr-3 text-[11.5px] font-medium text-neutral-300 transition-colors enabled:hover:border-amber-400/40 enabled:hover:text-white disabled:opacity-60"
                title={s.unavailable_reason ?? s.title ?? "View saved source"}
              >
                <span className="flex h-[17px] w-[17px] items-center justify-center rounded-[5px] bg-amber-400/15 font-mono text-[10px] text-amber-300">
                  {i + 1}
                </span>
                <span className="max-w-[220px] truncate">{s.title ?? s.source_id}</span>
                {s.unavailable_reason && <span className="text-neutral-400">Unavailable</span>}
                {s.linked_jira_key && (
                  <span className="font-mono text-[10px] text-neutral-500">{s.linked_jira_key}</span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

interface AssumptionItem {
  text: string;
  why_load_bearing: string;
  risk: string;
  stated_or_implicit: string;
}

function AssumptionCards({ items }: { items: AssumptionItem[] }) {
  const riskColor: Record<string, string> = {
    high: "bg-red-500/15 text-red-300",
    medium: "bg-amber-500/15 text-amber-300",
    low: "bg-emerald-500/15 text-emerald-300",
  };
  return (
    <div className="space-y-2">
      {items.map((a, i) => (
        <div key={i} className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3">
          <div className="flex items-start justify-between gap-3">
            <p className="text-[13px] font-medium text-neutral-100">{a.text}</p>
            <div className="flex shrink-0 gap-1">
              <span className={`rounded px-1.5 py-0.5 text-[10px] ${riskColor[a.risk] ?? "bg-white/5 text-neutral-400"}`}>
                {a.risk}
              </span>
              <span className="rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-neutral-400">
                {a.stated_or_implicit}
              </span>
            </div>
          </div>
          {a.why_load_bearing && (
            <p className="mt-1.5 text-[12px] text-neutral-400">
              <span className="text-neutral-500">If false: </span>
              {a.why_load_bearing}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}

interface DecisionItem {
  id?: number;
  title: string;
  decision: string;
  reasoning: string;
  outcome: string;
  alternatives?: { option?: string; why_rejected?: string }[];
  people?: { name?: string; role_in_decision?: string }[];
  source_ids?: string[];
}

function DecisionCards({ items }: { items: DecisionItem[] }) {
  const outcomeColor: Record<string, string> = {
    killed: "bg-red-500/15 text-red-300",
    failed: "bg-red-500/15 text-red-300",
    succeeded: "bg-emerald-500/15 text-emerald-300",
    active: "bg-blue-500/15 text-blue-300",
    unknown: "bg-white/5 text-neutral-400",
  };
  if (!items.length) return null;
  return (
    <div className="space-y-2">
      {items.map((d, i) => (
        <div key={i} className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-[13px] font-semibold text-neutral-100">{d.title}</p>
            {d.outcome && (
              <span className={`rounded px-1.5 py-0.5 text-[10px] ${outcomeColor[d.outcome] ?? "bg-white/5 text-neutral-400"}`}>
                {d.outcome}
              </span>
            )}
          </div>
          {d.decision && <p className="mt-1 text-[12px] text-neutral-300">{d.decision}</p>}
          {d.reasoning && <p className="mt-1 text-[12px] text-neutral-500">{d.reasoning}</p>}
          {typeof d.id === "number" && d.source_ids?.length ? (
            <div className="mt-3"><DecisionSources decisionId={d.id} sourceIds={d.source_ids} /></div>
          ) : null}
        </div>
      ))}
    </div>
  );
}
