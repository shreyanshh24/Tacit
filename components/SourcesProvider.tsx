"use client";

import { shortDate } from "@/lib/dates";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useSession } from "./SessionProvider";

export interface SourceDoc {
  document_id?: number;
  source_id: string;
  title?: string | null;
  author?: string | null;
  ts?: string | null;
  source?: string | null;
  content?: string | null;
  score?: number;
  superseded_at?: string | null;
  source_deleted_at?: string | null;
  saved_with_answer?: boolean;
  unavailable_reason?: string;
  linked_jira_key?: string | null;
  linked_jira_url?: string | null;
}

interface SourcesContextValue {
  openDocument: (doc: SourceDoc, projectId: number) => void;
}

const SourcesContext = createContext<SourcesContextValue | null>(null);

export function useSources(): SourcesContextValue {
  const ctx = useContext(SourcesContext);
  if (!ctx) throw new Error("useSources must be used within SourcesProvider");
  return ctx;
}

export function SourcesProvider({ children }: { children: React.ReactNode }) {
  const { project } = useSession();
  const projectId = project?.id ?? null;
  const [selected, setSelected] = useState<{ doc: SourceDoc; projectId: number } | null>(null);

  const openDocument = useCallback((doc: SourceDoc, sourceProjectId: number) => {
    setSelected({ doc, projectId: sourceProjectId });
  }, []);

  return (
    <SourcesContext.Provider value={{ openDocument }}>
      {children}
      <SlideOver doc={selected && selected.projectId === projectId ? selected.doc : null} onClose={() => setSelected(null)} />
    </SourcesContext.Provider>
  );
}

export function SlideOver({ doc, onClose }: { doc: SourceDoc | null; onClose: () => void }) {
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!doc) return;
    const previous = document.activeElement;
    closeButton.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [doc]);

  return (
    <div
      className={`fixed inset-0 z-50 ${doc ? "pointer-events-auto" : "pointer-events-none"}`}
      aria-hidden={!doc}
    >
      <div
        onClick={onClose}
        className={`absolute inset-0 bg-scrim transition-opacity duration-300 ${
          doc ? "opacity-100" : "opacity-0"
        }`}
      />
      <div
        role={doc ? "dialog" : undefined}
        aria-label={doc ? "Source document" : undefined}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
        }}
        className={`absolute right-0 top-0 h-full w-full max-w-md border-l border-line-strong bg-surface transition-transform duration-300 ${
          doc ? "translate-x-0 shadow-2xl" : "translate-x-full"
        }`}
      >
        {doc && (
          <div className="flex h-full flex-col">
            <div className="flex items-start justify-between border-b border-line px-6 py-5">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="break-all rounded bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent">
                    {doc.source_id}
                  </span>
                  {doc.source && (
                    <span className="rounded bg-surface px-2 py-0.5 text-xs text-ink">
                      {doc.source}
                    </span>
                  )}
                </div>
                <h3 className="mt-2 text-sm font-semibold text-foreground">{doc.title}</h3>
                {doc.source_deleted_at ? (
                  <div className="mt-1 text-xs text-warning">
                    <p>{doc.source === "jira" ? "Jira ticket deleted." : "Source file deleted."} Showing the copy cited by this {doc.saved_with_answer ? "answer" : "decision"}.</p>
                    <p>{doc.source === "jira" ? "Confirmed during re-import on" : "Detected by sync on"} <time dateTime={doc.source_deleted_at}>{doc.source_deleted_at.slice(0, 10)}</time> (UTC).</p>
                  </div>
                ) : doc.superseded_at && (
                  <p className="mt-1 text-xs text-muted">Earlier version cited by this {doc.saved_with_answer ? "answer" : "decision"}</p>
                )}
                {doc.saved_with_answer && !doc.superseded_at && !doc.source_deleted_at && (
                  <p className="mt-1 text-xs text-ink">Saved source for this answer</p>
                )}
                <p className="mt-1 text-xs text-muted">
                  {[doc.author, doc.ts && shortDate(doc.ts)].filter(Boolean).join(" · ")}
                </p>
                {doc.linked_jira_key && doc.linked_jira_url && (
                  <a
                    href={doc.linked_jira_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-2 inline-flex items-center gap-1 rounded-md bg-info/12 px-2 py-0.5 text-xs font-medium text-info hover:bg-info/12"
                  >
                    View in Jira: {doc.linked_jira_key} ↗
                  </a>
                )}
              </div>
              <button
                ref={closeButton}
                onClick={onClose}
                className="ml-3 shrink-0 rounded-md p-1.5 text-muted hover:bg-hover hover:text-ink"
                aria-label="Close"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                  <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-6 py-5">
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink">
                {doc.content}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
