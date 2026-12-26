"use client";

import { displayReader } from "@/lib/displayReader";
import DecisionSources from "@/components/DecisionSources";

export function AssumptionCards({ items: raw }: { items: unknown }) {
  const read = displayReader();
  const items = read.rows(raw).map(a => ({
    text: read.text(a.text), risk: read.text(a.risk) ?? "",
    why_load_bearing: read.text(a.why_load_bearing),
    stated_or_implicit: read.text(a.stated_or_implicit),
  }));
  const riskColor: Record<string, string> = {
    high: "bg-danger/12 text-danger",
    medium: "bg-warning/12 text-warning",
    low: "bg-success/12 text-success",
  };
  return (
    <div className="space-y-2">
      {read.incomplete && <p className="text-xs text-warning">Some card details are unavailable.</p>}
      {items.map((a, i) => (
        <div key={i} className="rounded-xl border border-line bg-surface p-3">
          <div className="flex items-start justify-between gap-3">
            <p className="text-[13px] font-medium text-foreground">{a.text}</p>
            <div className="flex shrink-0 gap-1">
              <span className={`rounded px-1.5 py-0.5 text-[10px] ${riskColor[a.risk] ?? "bg-surface text-ink"}`}>
                {a.risk}
              </span>
              <span className="rounded bg-surface px-1.5 py-0.5 text-[10px] text-ink">
                {a.stated_or_implicit}
              </span>
            </div>
          </div>
          {a.why_load_bearing && (
            <p className="mt-1.5 text-[12px] text-ink">
              <span className="text-muted">If false: </span>
              {a.why_load_bearing}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}

export function DecisionCards({ items: raw }: { items: unknown }) {
  const read = displayReader();
  const items = read.rows(raw).map(d => ({
    id: read.count(d.id), title: read.text(d.title), decision: read.text(d.decision),
    reasoning: read.text(d.reasoning), outcome: read.text(d.outcome),
    source_ids: read.strings(d.source_ids),
  }));
  const outcomeColor: Record<string, string> = {
    killed: "bg-danger/12 text-danger",
    failed: "bg-danger/12 text-danger",
    succeeded: "bg-success/12 text-success",
    active: "bg-info/12 text-info",
    unknown: "bg-surface text-ink",
  };
  if (!items.length && !read.incomplete) return null;
  return (
    <div className="space-y-2">
      {read.incomplete && <p className="text-xs text-warning">Some card details are unavailable.</p>}
      {items.map((d, i) => (
        <div key={i} className="rounded-xl border border-line bg-surface p-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-[13px] font-semibold text-foreground">{d.title}</p>
            {d.outcome && (
              <span className={`rounded px-1.5 py-0.5 text-[10px] ${outcomeColor[d.outcome] ?? "bg-surface text-ink"}`}>
                {d.outcome}
              </span>
            )}
          </div>
          {d.decision && <p className="mt-1 text-[12px] text-ink">{d.decision}</p>}
          {d.reasoning && <p className="mt-1 text-[12px] text-muted">{d.reasoning}</p>}
          {typeof d.id === "number" && d.source_ids?.length ? (
            <div className="mt-3"><DecisionSources decisionId={d.id} sourceIds={d.source_ids} /></div>
          ) : null}
        </div>
      ))}
    </div>
  );
}
