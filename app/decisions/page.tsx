"use client";

import { useCallback, useEffect, useState } from "react";
import TestOutcomes from "@/components/TestOutcomes";
import ScrumProposals from "@/components/ScrumProposals";
import SourceReview from "@/components/SourceReview";
import DecisionSources from "@/components/DecisionSources";
import DecisionVersions, { type VersionedDecision } from "@/components/DecisionVersions";
import type { HistoryFlag } from "@/lib/sourceAudit";
import type { SourceReviewState } from "@/lib/sourceReviewAcknowledgments";
import { reviewTargetId } from "@/lib/reviewLinks";

import type { AssumptionWarning } from "@/lib/assumptionChanges";

// Kept local so this client component never imports the server-only
// assumptionChanges module (which pulls in the DB driver).
const RESOLUTION_STATES = ["valid", "needs-revision", "invalid"] as const;
const statusLabel: Record<(typeof RESOLUTION_STATES)[number], string> = {
  valid: "Valid",
  "needs-revision": "Needs revision",
  invalid: "Invalid",
};

interface Alternative {
  option?: string;
  why_rejected?: string;
}
interface Person {
  name?: string;
  role_in_decision?: string;
}
interface Decision extends VersionedDecision {
  assumptionWarnings?: AssumptionWarning[];
  reasoning: string | null;
  outcome: string | null;
  ts: string | null;
  alternatives: Alternative[];
  people: Person[];
  source_ids: string[];
  sourceReview?: HistoryFlag[];
  sourceReviewState?: SourceReviewState | null;
}

const outcomeStyle: Record<string, string> = {
  succeeded: "bg-success/12 text-success",
  active: "bg-success/12 text-success",
  killed: "bg-danger/12 text-danger",
  failed: "bg-danger/12 text-danger",
  unknown: "bg-hover text-ink",
};

async function fetchDecisions(signal?: AbortSignal): Promise<Decision[]> {
  const res = await fetch("/api/decisions", { signal });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Failed to load decisions");
  return data.decisions;
}

export default function DecisionsPage() {
  const [decisions, setDecisions] = useState<Decision[] | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [extractionSummary, setExtractionSummary] = useState<string | null>(null);
  const [resolving, setResolving] = useState(false);

  const load = useCallback((signal?: AbortSignal) =>
    fetchDecisions(signal).then(rows => {
      if (!signal?.aborted) {
        setError(null);
        setDecisions(rows);
      }
    }).catch(e => {
      if (!signal?.aborted) setError(String(e.message ?? e));
    }), []);

  const resolveWarning = useCallback(async (assumptionId: number, decisionId: number, status: string) => {
    setResolving(true);
    try {
      const res = await fetch("/api/assumptions/resolve", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assumptionId, decisionId, status }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "Could not save the review.");
      }
      await load();
    } finally {
      setResolving(false);
    }
  }, [load]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    if (!decisions?.length) return;
    const anchor = reviewTargetId(window.location.search, window.location.hash, "decision");
    if (anchor) {
      const target = document.getElementById(anchor);
      target?.scrollIntoView({ block: "start" });
      target?.focus({ preventScroll: true });
    }
  }, [decisions]);

  async function extract() {
    if (extracting) return;
    setExtracting(true);
    setError(null);
    setExtractionSummary(null);
    try {
      const res = await fetch("/api/decisions", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Extraction failed");
      await load();
      const added = data.decisions === 0 ? "No new decisions." :
        `Added ${data.decisions} ${data.decisions === 1 ? "decision" : "decisions"}.`;
      setExtractionSummary(data.failed
        ? `${added} Could not process ${data.failed} ${data.failed === 1 ? "source" : "sources"}. Run extraction again to retry.`
        : added);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setExtracting(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-12 sm:px-8 sm:py-14">
      <header className="mb-9">
        <h1 className="archive-heading">Decision log</h1>
        <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted">
          What the project decided, why, and how it turned out.
        </p>
      </header>

      <ScrumProposals reload={load} />
      <TestOutcomes />

      <div className="mb-6 flex flex-wrap items-center gap-3">
        <button
          onClick={extract}
          disabled={extracting}
          className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm text-accent hover:border-accent disabled:opacity-50"
        >
          {extracting ? "Extracting decisions…" : "↻ Re-extract from memory"}
        </button>
        <span className="text-xs text-muted">
          Find decisions in new or updated sources. Existing decisions stay in the log.
        </span>
      </div>

      {extractionSummary && <p role="status" className="mb-4 text-sm text-ink">{extractionSummary}</p>}

      {error && (
        <p className="mb-4 rounded-lg border border-danger/35 bg-danger/12 px-3 py-2 text-[13px] text-danger">
          {error}
        </p>
      )}

      {decisions && decisions.length === 0 && (
        <p className="rounded-xl border border-line bg-surface px-5 py-6 text-sm text-muted">
          No decisions extracted yet. Import Jira issues or capture docs, then click
          &ldquo;Re-extract from memory.&rdquo;
        </p>
      )}

      <div className="space-y-3">
        {decisions?.map((d) => {
          const oc = d.supersededBy ? "superseded" : (d.outcome ?? "unknown").toLowerCase();
          return (
            <div
              key={d.id}
              id={`decision-${d.id}`}
              tabIndex={-1}
              className="archive-record scroll-mt-20 p-5"
            >
              <div className="flex items-start justify-between gap-3">
                <h3 className="text-sm font-semibold text-foreground">{d.title ?? "Untitled decision"}</h3>
                <span
                  className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium uppercase tracking-wide ${
                    outcomeStyle[oc] ?? outcomeStyle.unknown
                  }`}
                >
                  {oc}
                </span>
              </div>
              {d.decision && <p className="mt-2 text-sm text-foreground">{d.decision}</p>}
              <DecisionVersions item={d} decisions={decisions} reload={load} />
              {d.assumptionWarnings?.map(w => {
                const resolved = w.resolution;
                return (
                  <aside key={w.assumptionId} className={`mt-3 rounded-lg border p-3 text-sm ${
                    resolved ? "border-line bg-hover/40" : "border-warning/40 bg-warning/10"
                  }`}>
                    <strong>{resolved ? `Assumption marked ${statusLabel[resolved.status]}` : "Recheck this assumption"}</strong>
                    <p className="my-1">{w.text}</p>
                    <p className="text-xs text-muted">
                      {w.ticket}{w.via && " → " + w.via} · This decision changed since the plan was saved.{" "}
                      <a className="underline" href={"#decision-" + w.originalId}>Compare original decision</a>
                      {resolved?.reviewedBy && ` · reviewed by ${resolved.reviewedBy}`}
                    </p>
                    <div className="mt-2 flex gap-2">
                      {RESOLUTION_STATES.map(st => (
                        <button key={st} type="button" disabled={resolving}
                          aria-pressed={resolved?.status === st}
                          onClick={() => resolveWarning(w.assumptionId, d.id, st)}
                          className="rounded-md border border-line-strong px-2.5 py-1 text-xs aria-pressed:bg-accent aria-pressed:text-accent-ink disabled:opacity-50">
                          {statusLabel[st]}
                        </button>
                      ))}
                    </div>
                  </aside>
                );
              })}
              {d.supersededBy && d.outcome && (
                <p className="mt-1 text-xs text-muted">Recorded outcome at the time · {d.outcome}</p>
              )}
              {d.reasoning && (
                <p className="mt-1.5 text-[13px] leading-relaxed text-ink">
                  <span className="text-muted">Why: </span>
                  {d.reasoning}
                </p>
              )}

              {d.alternatives.length > 0 && (
                <div className="mt-3">
                  <p className="text-[11px] font-medium uppercase tracking-widest text-muted">
                    Alternatives considered
                  </p>
                  <ul className="mt-1 space-y-1">
                    {d.alternatives.map((a, i) => (
                      <li key={i} className="text-[13px] text-ink">
                        <span className="text-ink">{a.option}</span>
                        {a.why_rejected ? ` — ${a.why_rejected}` : ""}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="mt-3 flex flex-wrap items-center gap-2">
                {d.people.map((p, i) => (
                  <span
                    key={i}
                    className="rounded-full bg-surface px-2 py-0.5 text-[11px] text-ink"
                  >
                    {p.name}
                    {p.role_in_decision ? ` · ${p.role_in_decision}` : ""}
                  </span>
                ))}
                <DecisionSources decisionId={d.id} sourceIds={d.source_ids} />
                {d.ts && <span className="text-[11px] text-muted">{d.ts}</span>}
              </div>
              {!!d.sourceReview?.length && (
                <div className="mt-3">
                  <SourceReview
                    key={d.sourceReviewState?.version}
                    flags={d.sourceReview}
                    record="decision"
                    recordId={d.id}
                    state={d.sourceReviewState}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
