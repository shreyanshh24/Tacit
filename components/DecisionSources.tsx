"use client";

import { useEffect, useRef, useState } from "react";
import { useSession } from "./SessionProvider";
import { useSources, type SourceDoc } from "./SourcesProvider";

export default function DecisionSources({
  decisionId, sourceIds,
}: {
  decisionId: number;
  sourceIds: readonly string[];
}) {
  const { project } = useSession();
  return <SourceButtons key={`${project?.id ?? ""}:${decisionId}`}
    decisionId={decisionId} sourceIds={sourceIds} projectId={project?.id ?? null} />;
}

function SourceButtons({ decisionId, sourceIds, projectId }: {
  decisionId: number;
  sourceIds: readonly string[];
  projectId: number | null;
}) {
  const { openDocument } = useSources();
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const refs = [...new Set(sourceIds.filter((ref) => typeof ref === "string" && ref.trim()))];

  useEffect(() => () => request.current?.abort(), []);
  if (!refs.length) return null;

  async function open(ref: string) {
    if (projectId === null || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError(null);
    setLoading(ref);
    try {
      const params = new URLSearchParams({ ref });
      const response = await fetch(`/api/decisions/${decisionId}/sources?${params}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const data = await response.json() as { projectId?: number; document?: SourceDoc; error?: string };
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(data.error ?? "Could not open this source.");
      if (!data.document || data.projectId !== projectId) throw new Error("This source is unavailable in the selected project.");
      openDocument(data.document, projectId);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Could not open this source.");
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setLoading(null);
      }
    }
  }

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {refs.map((ref) => (
        <button
          key={ref}
          type="button"
          aria-label={`Open source ${ref}`}
          aria-busy={loading === ref}
          disabled={loading !== null}
          onClick={() => void open(ref)}
          className="max-w-full break-all rounded bg-amber-400/15 px-1.5 py-0.5 text-left text-[11px] font-medium text-amber-200 hover:bg-amber-400/25 hover:underline focus-visible:outline-2 focus-visible:outline-amber-300 disabled:opacity-60"
        >
          {loading === ref ? "Opening source…" : ref}
        </button>
      ))}
      {error && <p role="alert" className="w-full text-xs text-red-300">{error}</p>}
    </div>
  );
}
