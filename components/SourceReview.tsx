"use client";

import { useState } from "react";
import type { HistoryFlag } from "@/lib/sourceAudit";
import type { ReviewRecord, SourceReviewState } from "@/lib/sourceReviewAcknowledgments";

const descriptions = {
  "quarantined-source": {
    label: "Quarantined source",
    detail: "Matching documents are hidden from new searches in this project.",
  },
  "possible-shared-source": {
    label: "Possible shared import",
    detail: "The source may have come from an older shared import. Check whether it belongs in this project.",
  },
  "legacy-path-only": {
    label: "Older source path",
    detail: "Tacit could not find the matching document or saved version in this project.",
  },
} satisfies Record<HistoryFlag["status"], { label: string; detail: string }>;

export default function SourceReview({
  flags, record, recordId, state,
}: {
  flags?: readonly HistoryFlag[];
  record: ReviewRecord;
  recordId?: number;
  state?: SourceReviewState | null;
}) {
  const [saved, setSaved] = useState<SourceReviewState | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!flags?.length) return null;
  const current = state && !state.reviewedAt && saved?.version === state.version ? saved : state;

  async function markReviewed() {
    if (!current || recordId === undefined || saving) return;
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/source-reviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: record, id: recordId, version: current.version }),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(data.error ?? "Could not save the review.");
        return;
      }
      setSaved(data.sourceReviewState);
    } catch {
      setError("Could not save the review. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <details className="rounded-lg border border-amber-400/25 bg-amber-400/[0.06] px-3 py-2">
      <summary className="cursor-pointer rounded text-sm font-medium text-amber-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300">
        {current?.reviewedAt ? "Sources reviewed" : `Review ${flags.length} ${flags.length === 1 ? "source" : "sources"}`}
      </summary>
      <p className="mt-2 text-xs leading-relaxed text-neutral-300">
        {record === "answer"
          ? "These flags come from saved source information. That doesn’t tell us which sources the answer used."
          : "These flags describe this decision’s saved sources. Review the sources before drawing conclusions about the decision."}
      </p>
      <ul className="mt-2 divide-y divide-amber-400/15">
        {flags.map(({ sourceId, status, documentIds }) => (
          <li key={JSON.stringify([sourceId, status, documentIds])} className="py-2 text-xs leading-relaxed">
            <div className="font-medium text-amber-100">{descriptions[status].label}</div>
            {sourceId && <div className="break-all font-mono text-neutral-300">{sourceId}</div>}
            {documentIds.length > 0 && (
              <div className="text-neutral-400">
                {documentIds.length === 1 ? "Document" : "Documents"} {documentIds.map((id) => `#${id}`).join(", ")}
              </div>
            )}
            <p className="text-neutral-400">{descriptions[status].detail}</p>
          </li>
        ))}
      </ul>
      {current && (
        <div className="mt-2 border-t border-amber-400/15 pt-2">
          {current.reviewedAt ? (
            <p className="text-xs text-neutral-300" role="status">
              {current.reviewedBy ? `Reviewed by ${current.reviewedBy}` : "Reviewed"}
              {" · "}
              <time dateTime={current.reviewedAt}>
                {current.reviewedAt.slice(0, 16).replace("T", " ")} UTC
              </time>
            </p>
          ) : recordId !== undefined && (
            <button
              type="button"
              onClick={markReviewed}
              disabled={saving}
              className="rounded-md border border-amber-400/30 px-2.5 py-1 text-xs font-medium text-amber-100 hover:bg-amber-400/15 focus-visible:outline-2 focus-visible:outline-amber-300 disabled:opacity-50"
            >
              {saving ? "Saving…" : "Mark reviewed"}
            </button>
          )}
          {error && <p className="mt-1 text-xs text-red-300" role="alert">{error}</p>}
        </div>
      )}
    </details>
  );
}
