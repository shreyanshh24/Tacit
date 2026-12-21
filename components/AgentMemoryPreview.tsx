"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

interface PreviewResult {
  ticket: string;
  decisions: { id: number; href: string; title: string; decision: string; savedAt: string | null; outcome: string | null }[];
}

export default function AgentMemoryPreview({ agentId }: { agentId: number }) {
  const [ticket, setTicket] = useState("");
  const [result, setResult] = useState<PreviewResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading || !ticket.trim()) return;
    setLoading(true);
    setResult(null);
    setError(null);
    try {
      const query = new URLSearchParams({ ticket });
      const response = await fetch(`/api/agents/${agentId}/memory?${query}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load project memory.");
      setResult(data as PreviewResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load project memory.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="mt-6 rounded-xl border border-white/10 p-4">
      <h2 className="text-sm font-medium text-neutral-200">Project memory preview</h2>
      <form onSubmit={search} className="mt-2 flex flex-wrap items-end gap-2">
        <label className="text-xs text-neutral-300">
          Jira issue key
          <input value={ticket} onChange={(event) => setTicket(event.target.value)} placeholder="TEAM-42"
            className="mt-1 block rounded-md border border-white/10 bg-white/5 px-3 py-2 text-sm text-white" />
        </label>
        <button type="submit" disabled={loading || !ticket.trim()}
          className="rounded-md bg-amber-400/15 px-3 py-2 text-sm text-amber-200 disabled:opacity-50">
          {loading ? "Searching…" : "Find saved decisions"}
        </button>
      </form>
      {error && <p role="alert" className="mt-2 text-xs text-red-300">{error}</p>}
      {result?.decisions.length === 0 && <p role="status" className="mt-2 text-xs text-neutral-400">No eligible saved decisions for {result.ticket}.</p>}
      {!!result?.decisions.length && (
        <ul aria-label={`Saved decisions for ${result.ticket}`} className="mt-3 space-y-3">
          {result.decisions.map((item) => (
            <li key={item.id} className="text-sm">
              <Link href={item.href} className="text-amber-200 hover:underline">{item.title}</Link>
              <p className="mt-1 break-words text-neutral-300">{item.decision}</p>
              {(item.savedAt || item.outcome) && (
                <p className="mt-1 text-xs text-neutral-400">{[item.savedAt, item.outcome].filter(Boolean).join(" · ")}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
