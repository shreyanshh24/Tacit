"use client";

import { useState } from "react";
import { JOBS } from "@/lib/projectAccess";

export default function ProfileForm({ name: start, job: current, action, onSaved, onCancel }: {
  name: string; job?: string | null; action: string; onSaved: () => Promise<void>; onCancel?: () => void;
}) {
  const [name, setName] = useState(start);
  const [job, setJob] = useState(current ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/profile", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, job }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.error);
      await onSaved();
    } catch (e) {
      setError((e as Error).message || "Could not save. Try again.");
    } finally { setBusy(false); }
  }
  return (
    <form onSubmit={save} className="space-y-5">
      <label className="block text-xs text-muted">
        Your name
        <input className="field mt-1" value={name} maxLength={80} required onChange={e => setName(e.target.value)} autoComplete="name" />
      </label>
      <fieldset>
        <legend className="text-xs text-muted">What do you do?</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {JOBS.map(option => (
            <button key={option} type="button" className="choice" aria-pressed={job === option} onClick={() => setJob(option)}>{option}</button>
          ))}
        </div>
        <p className="mt-3 text-sm text-ink">Project managers create projects. Everyone else joins one.</p>
      </fieldset>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <div className="flex gap-3">
        <button className="button-main" disabled={busy || !name.trim() || !job}>{busy ? "Saving…" : action}</button>
        {onCancel && <button type="button" className="button-quiet" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}
