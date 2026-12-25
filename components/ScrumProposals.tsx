"use client";

import { useEffect, useState } from "react";

interface Proposal {
  id: number;
  run_id: number;
  title: string;
  decision: string;
  reasoning: string;
  outcome: string;
  sources: string[];
  filename: string;
  transcript: string;
  alternatives: { option: string; why_rejected: string }[];
  people: { name: string; role_in_decision: string }[];
}

const endpoint = "/api/decisions/proposals";

async function fetchProposals(signal?: AbortSignal): Promise<Proposal[]> {
  const response = await fetch(endpoint, { signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data.proposals;
}

export default function ScrumProposals({ reload }: { reload: () => Promise<void> }) {
  const [items, setItems] = useState<Proposal[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    fetchProposals(controller.signal).then(setItems).catch(() => {
      if (!controller.signal.aborted) setError("Could not load Daily Scrum proposals. Refresh to retry.");
    });
    return () => controller.abort();
  }, []);

  async function review(item: Proposal, action: "approve" | "reject") {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, action }),
      });
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 409 || response.status === 404) await Promise.all([fetchProposals().then(setItems), reload()]);
        throw new Error(data.error);
      }
      setItems(current => current.filter(p => p.id !== item.id));
      setMessage(action === "approve" ? "Saved to the decision log." : "Rejected. Project memory is unchanged.");
      if (action === "approve") await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Refresh to check the review status.");
    } finally {
      setBusy(false);
    }
  }

  if (!items.length && !error && !message) return null;
  return (
    <section aria-label="Daily Scrum proposals" className="mb-8 space-y-3 text-sm text-ink">
      {items.length > 0 && <>
        <h2 className="text-lg font-semibold">Daily Scrum · Awaiting approval ({items.length})</h2>
        <p className="text-muted">Check these suggestions against the standup. Only approved decisions enter project memory.</p>
      </>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert" className="text-danger">{error}</p>}
      {items.map(item => (
        <article key={item.id} className="space-y-3 rounded-xl border border-line-strong bg-surface p-5 wrap-anywhere">
          <p className="text-xs text-muted">Run #{item.run_id} · {item.sources.join(", ")} · {item.outcome}</p>
          <h3 className="font-semibold">{item.title}</h3>
          <p>{item.decision}</p>
          {item.reasoning && <p className="text-muted">{item.reasoning}</p>}
          {item.people.map((p, i) => <p key={i}>Participant · {p.name} {p.role_in_decision}</p>)}
          {item.alternatives.map((a, i) => <p key={i}>Alternative · {a.option} {a.why_rejected}</p>)}
          <details>
            <summary className="cursor-pointer text-accent">Read standup · {item.filename}</summary>
            <p className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap text-muted">{item.transcript}</p>
          </details>
          <div className="flex flex-wrap gap-3">
            <button disabled={busy} onClick={() => review(item, "approve")}
              className="rounded-lg bg-accent px-4 py-2 font-medium text-accent-ink disabled:opacity-50">Approve &amp; save</button>
            <button disabled={busy} onClick={() => review(item, "reject")}
              className="rounded-lg border border-line-strong px-4 py-2 text-danger disabled:opacity-50">Reject</button>
          </div>
        </article>
      ))}
    </section>
  );
}
