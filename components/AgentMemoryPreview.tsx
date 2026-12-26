"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

interface PreviewResult {
  ticket: string;
  decisions: { id: number; href: string; title: string; decision: string; savedAt: string | null; outcome: string | null;
    relatedVia?: { from: string; to: string } }[];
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
    <section className="mt-6 rounded-xl border border-line-strong p-4">
      <h2 className="text-sm font-medium text-foreground">Project memory preview</h2>
      <form onSubmit={search} className="mt-2 flex flex-wrap items-end gap-2">
        <label className="text-xs text-ink">
          Jira issue key
          <input value={ticket} onChange={(event) => setTicket(event.target.value)} placeholder="TEAM-42"
            className="mt-1 block rounded-md border border-line-strong bg-surface px-3 py-2 text-sm text-foreground" />
        </label>
        <button type="submit" disabled={loading || !ticket.trim()}
          className="rounded-md bg-accent-soft px-3 py-2 text-sm text-accent disabled:opacity-50">
          {loading ? "Searching…" : "Find saved decisions"}
        </button>
      </form>
      {error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
      {result?.decisions.length === 0 && <p role="status" className="mt-2 text-xs text-ink">No eligible saved decisions for {result.ticket}.</p>}
      {!!result?.decisions.length && (
        <ul aria-label={`Saved decisions for ${result.ticket}`} className="mt-3 space-y-3">
          {result.decisions.map((item) => (
            <li key={item.id} className="text-sm">
              <Link href={item.href} className="text-accent hover:underline">{item.title}</Link>
              {item.relatedVia && <p className="text-xs text-muted">
                Related Jira ticket · {item.relatedVia.from} → {item.relatedVia.to}
              </p>}
              <p className="mt-1 break-words text-ink">{item.decision}</p>
              {(item.savedAt || item.outcome) && (
                <p className="mt-1 text-xs text-ink">{[item.savedAt, item.outcome].filter(Boolean).join(" · ")}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
