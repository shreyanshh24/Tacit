"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSession } from "@/components/SessionProvider";
import StoneSlot from "@/components/StoneSlot";
import Chevron from "@/components/Chevron";
import Prose from "@/components/Prose";
import SearchBox from "@/components/SearchBox";
import { decidedAt, decidedBy, groupDecisions, searchDecisions, type DecisionGroup } from "@/lib/decisionGroups";
import { shortDate } from "@/lib/dates";
import { pickRings, type RingDecision } from "@/lib/rings";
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
  savedByName?: string | null;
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
  const { sample } = useSession();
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

  // The ring for the decision being read lights up.
  const [inView, setInView] = useState(0);
  const [query, setQuery] = useState("");
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  const groups = useMemo(() => groupDecisions(decisions ?? []), [decisions]);
  const found = useMemo(() => searchDecisions(groups, query), [groups, query]);
  const list = useRef<HTMLDivElement>(null);
  const rings = useMemo(() => pickRings((decisions ?? []).filter(d => d.decision) as RingDecision[], inView ? [inView] : []), [decisions, inView]);
  useEffect(() => {
    const watch = new IntersectionObserver(entries => {
      const hit = entries.find(e => e.isIntersecting);
      if (hit) setInView(Number(hit.target.id.replace("decision-", "")));
    }, { rootMargin: "-38% 0px -58% 0px" });
    list.current?.querySelectorAll(".decision").forEach(row => watch.observe(row));
    return () => watch.disconnect();
  }, [decisions, query]);

  useEffect(() => {
    if (!decisions?.length) return;
    function go() {
      const anchor = reviewTargetId(window.location.search, window.location.hash, "decision");
      if (!anchor) return;
      const id = Number(anchor.replace("decision-", ""));
      // An earlier version sits inside its decision, so open that first.
      setOpened(set => new Set(set).add(id));
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const target = document.getElementById(anchor);
        target?.scrollIntoView({ block: "start" });
        target?.focus({ preventScroll: true });
      }));
    }
    const frame = requestAnimationFrame(go);
    const jump = () => { window.history.replaceState(null, "", window.location.pathname + window.location.hash); setQuery(""); go(); };
    window.addEventListener("hashchange", jump);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("hashchange", jump); };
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
    <div className="page">
      <StoneSlot className="stone-decisions" rings={rings.length || 9} active={rings.findIndex(r => r.id === inView)}
        onPick={rings.length ? ring => document.getElementById("decision-" + rings[ring].id)?.scrollIntoView({ behavior: "smooth", block: "center" }) : undefined} />
      <header className="mb-9">
        <h1 className="archive-heading">Decision log</h1>
        <p className="page-lede">
          What the project decided, why, and how it turned out.
        </p>
      </header>

      {!sample && <><ScrumProposals reload={load} />
      <TestOutcomes />

      <div className="mb-6 flex flex-wrap items-center gap-3">
        <button
          onClick={extract}
          disabled={extracting}
          className="button-quiet"
        >
          {extracting ? "Extracting decisions…" : "Find new decisions"}
        </button>
        <span className="text-xs text-muted">
          Reads new or updated sources. Existing decisions stay in the log.
        </span>
      </div></>}

      {extractionSummary && <p role="status" className="mb-4 text-sm text-ink">{extractionSummary}</p>}

      {error && (
        <p className="mb-4 rounded-full border border-danger/35 bg-danger/12 px-3 py-2 text-sm text-danger">
          {error}
        </p>
      )}

      {decisions && decisions.length === 0 && (
        <p className="py-4 text-sm text-muted">
          No decisions extracted yet. Import Jira issues or capture docs, then click
          &ldquo;Find new decisions.&rdquo;
        </p>
      )}

      {groups.length > 0 && (
        <div className="find-bar">
          <SearchBox value={query} onChange={setQuery} label="Search decisions, people or tickets" />
          <p role="status">{query.trim() ? `${found.length} of ${groups.length}` : groups.length + (groups.length === 1 ? " decision" : " decisions")}</p>
        </div>
      )}
      {groups.length > 0 && !found.length && <p className="py-6 text-ink">No decision mentions that. Try a person, a ticket or fewer words.</p>}

      <div ref={list} className="ledger">
        {found.map(group => (
          <DecisionEntry key={group.current.id} group={group} opened={opened} all={decisions ?? []} reload={load}
            resolving={resolving} onResolve={resolveWarning} onLook={setInView} />
        ))}
      </div>
    </div>
  );
}

type Resolve = (assumptionId: number, decisionId: number, status: string) => void;

function DecisionEntry({ group, opened, all, reload, resolving, onResolve, onLook }: {
  group: DecisionGroup<Decision>; opened: ReadonlySet<number>; all: Decision[]; reload: () => Promise<void>;
  resolving: boolean; onResolve: Resolve; onLook: (id: number) => void;
}) {
  const { sample } = useSession();
  const { current: d, earlier } = group;
  // Null until someone clicks, so a link can open it.
  const [thread, setThread] = useState<boolean | null>(null);
  const showThread = thread ?? earlier.some(e => opened.has(e.id));
  const by = decidedBy(d), outcome = (d.supersededBy ? "superseded" : d.outcome ?? "").toLowerCase();
  return (
    <article id={`decision-${d.id}`} tabIndex={-1} onPointerEnter={() => onLook(d.id)} className="ledger-row decision scroll-mt-20">
      <div className="decision-when">
        <time dateTime={decidedAt(d)}>{shortDate(decidedAt(d))}</time>
        <span>#{d.id}</span>
      </div>
      <div className="min-w-0">
        <div className="flex items-start justify-between gap-3">
          <h2 className="decision-title">{d.title ?? "Untitled decision"}</h2>
          {outcome && outcome !== "unknown" && (
            <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium first-letter:uppercase ${outcomeStyle[outcome] ?? outcomeStyle.unknown}`}>{outcome}</span>
          )}
        </div>
        {d.decision && d.decision !== d.title && <p className="decision-text"><Prose>{d.decision}</Prose></p>}
        {by && <p className="mt-1 text-xs text-muted">{d.changedByName ? "Changed by" : d.savedByName ? "Saved by" : "Decided by"} {by}</p>}
        <DecisionAlerts d={d} resolving={resolving} onResolve={onResolve} />
        <DecisionMore d={d} open={opened.has(d.id)} />
        {!sample && <DecisionVersions threaded item={d} decisions={all} reload={reload} />}

        {earlier.length > 0 && (
          <div className="thread">
            <button type="button" aria-expanded={showThread} className="thread-toggle" onClick={() => setThread(!showThread)}>
              {showThread ? "Hide" : "Show"} {earlier.length} earlier {earlier.length === 1 ? "version" : "versions"} <Chevron open={showThread} />
            </button>
            {showThread && earlier.map((old, i) => {
              const next = i ? earlier[i - 1] : d;
              return (
                <div key={old.id} id={`decision-${old.id}`} tabIndex={-1} className="thread-item scroll-mt-20">
                  <p className="thread-why">
                    Replaced {shortDate(next.changedAt)}{next.changedByName && " by " + next.changedByName}{next.changeReason && <>: “{next.changeReason}”</>}
                  </p>
                  <p className="thread-text"><Prose>{old.decision ?? old.title ?? ""}</Prose></p>
                  <p className="text-xs text-muted">Version {old.version} · #{old.id} · from {shortDate(decidedAt(old))}{old.outcome && " · was " + old.outcome}</p>
                  <DecisionAlerts d={old} resolving={resolving} onResolve={onResolve} />
                  <DecisionMore d={old} open={opened.has(old.id)} />
                </div>
              );
            })}
          </div>
        )}
      </div>
    </article>
  );
}

/** Things that need a person. These are never folded away. */
function DecisionAlerts({ d, resolving, onResolve }: { d: Decision; resolving: boolean; onResolve: Resolve }) {
  return (
    <>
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
                          onClick={() => onResolve(w.assumptionId, d.id, st)}
                          className="rounded-full border border-line-strong px-2.5 py-1 text-xs aria-pressed:bg-accent aria-pressed:text-accent-ink disabled:opacity-50">
                          {statusLabel[st]}
                        </button>
                      ))}
                    </div>
                  </aside>
                );
              })}
      {!!d.sourceReview?.length && (
        <div className="mt-3">
          <SourceReview key={d.sourceReviewState?.version} flags={d.sourceReview} record="decision" recordId={d.id} state={d.sourceReviewState} />
        </div>
      )}
    </>
  );
}

function DecisionMore({ d, open }: { d: Decision; open: boolean }) {
  if (!d.reasoning && !d.alternatives.length && !d.people.length && !d.source_ids.length) return null;
  return (
    <details className="fold mt-3" open={open}>
      <summary>Why and where it came from <Chevron /></summary>
      <div className="space-y-3 pt-2">
        {d.reasoning && <p className="text-ink"><Prose>{d.reasoning}</Prose></p>}
        {d.alternatives.length > 0 && (
          <div>
            <p className="text-xs text-muted">Also considered</p>
            <ul className="mt-1 space-y-1 text-ink">
              {d.alternatives.map((a, i) => <li key={i}>{a.option}{a.why_rejected && <span className="text-muted">. {a.why_rejected}</span>}</li>)}
            </ul>
          </div>
        )}
        {d.people.some(p => p.name) && (
          <p className="text-xs text-muted">{d.people.filter(p => p.name).map(p => p.name + (p.role_in_decision ? ` (${p.role_in_decision})` : "")).join(", ")}</p>
        )}
        <DecisionSources decisionId={d.id} sourceIds={d.source_ids} />
      </div>
    </details>
  );
}
