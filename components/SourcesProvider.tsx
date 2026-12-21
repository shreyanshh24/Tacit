"use client";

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
        className={`absolute inset-0 bg-black/60 transition-opacity duration-300 ${
          doc ? "opacity-100" : "opacity-0"
        }`}
      />
      <div
        role={doc ? "dialog" : undefined}
        aria-label={doc ? "Source document" : undefined}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
        }}
        className={`absolute right-0 top-0 h-full w-full max-w-md border-l border-white/10 bg-[#0d0d10] shadow-2xl transition-transform duration-300 ${
          doc ? "translate-x-0" : "translate-x-full"
        }`}
      >
        {doc && (
          <div className="flex h-full flex-col">
            <div className="flex items-start justify-between border-b border-white/5 px-6 py-5">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="break-all rounded bg-amber-400/15 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                    {doc.source_id}
                  </span>
                  {doc.source && (
                    <span className="rounded bg-white/5 px-2 py-0.5 text-[11px] text-neutral-400">
                      {doc.source}
                    </span>
                  )}
                </div>
                <h3 className="mt-2 text-sm font-semibold text-white">{doc.title}</h3>
                {doc.source_deleted_at ? (
                  <div className="mt-1 text-xs text-amber-300">
                    <p>{doc.source === "jira" ? "Jira ticket deleted." : "Source file deleted."} Showing the copy cited by this {doc.saved_with_answer ? "answer" : "decision"}.</p>
                    <p>{doc.source === "jira" ? "Confirmed during re-import on" : "Detected by sync on"} <time dateTime={doc.source_deleted_at}>{doc.source_deleted_at.slice(0, 10)}</time> (UTC).</p>
                  </div>
                ) : doc.superseded_at && (
                  <p className="mt-1 text-xs text-amber-300">Earlier version cited by this {doc.saved_with_answer ? "answer" : "decision"}</p>
                )}
                {doc.saved_with_answer && !doc.superseded_at && !doc.source_deleted_at && (
                  <p className="mt-1 text-xs text-neutral-400">Saved source for this answer</p>
                )}
                <p className="mt-1 text-xs text-neutral-500">
                  {doc.author} {doc.ts ? `· ${doc.ts}` : ""}
                </p>
                {doc.linked_jira_key && doc.linked_jira_url && (
                  <a
                    href={doc.linked_jira_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-2 inline-flex items-center gap-1 rounded-md bg-blue-400/15 px-2 py-0.5 text-[11px] font-medium text-blue-300 hover:bg-blue-400/25"
                  >
                    View in Jira: {doc.linked_jira_key} ↗
                  </a>
                )}
              </div>
              <button
                ref={closeButton}
                onClick={onClose}
                className="ml-3 shrink-0 rounded-md p-1.5 text-neutral-500 hover:bg-white/5 hover:text-neutral-300"
                aria-label="Close"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                  <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-6 py-5">
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-neutral-300">
                {doc.content}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
