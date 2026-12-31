"use client";

import { useEffect, useState } from "react";
import { useSession } from "./SessionProvider";

async function ask(body: object) {
  const response = await fetch("/api/access", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }).catch(() => null);
  if (!response?.ok) throw new Error((await response?.json().catch(() => null))?.error || "Could not send your request. Try again.");
}

/** The request form. Signed-in people write only the reason, because Google already gave the rest. */
export function AccessForm({ onSent }: { onSent: () => void }) {
  const { member } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await ask(Object.fromEntries(new FormData(event.currentTarget)));
      onSent();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      {!member && <>
        <label className="block text-xs text-muted">Your name
          <input name="name" required maxLength={80} autoComplete="name" className="field mt-1" />
        </label>
        <label className="block text-xs text-muted">Your Google email. You will sign in with it.
          <input name="email" type="email" required maxLength={254} autoComplete="email" className="field mt-1" />
        </label>
      </>}
      <label className="block text-xs text-muted">{member ? "What would you use Tacit for?" : "What would you use Tacit for, or what would you like to know?"}
        <textarea name="reason" required maxLength={500} rows={3} className="field mt-1" />
      </label>
      <div hidden aria-hidden="true"><input name="website" tabIndex={-1} autoComplete="off" /></div>
      <button className="button-main" disabled={busy}>{busy ? "Sending…" : "Ask for access"}</button>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </form>
  );
}

/** What someone without access sees where the new project form would be. */
export default function AskAccess() {
  const { access, member, refresh } = useSession();
  const waiting = access === "pending";
  useEffect(() => {
    if (!waiting) return;
    // They get in without reloading once the admin accepts.
    const timer = setInterval(() => void refresh(), 20_000);
    return () => clearInterval(timer);
  }, [waiting, refresh]);
  if (waiting) return (
    <div role="status" className="border-y border-line py-4">
      <p className="text-foreground"><b>Your request is waiting</b></p>
      <p className="mt-1 text-sm text-ink">You will be able to create projects here once {member?.email} is accepted. You can close this page and come back later.</p>
    </div>
  );
  if (access === "declined" || access === "removed") return (
    <p className="border-y border-line py-4 text-sm text-ink">
      {access === "declined" ? "Your request to create projects was not accepted." : "Your access to Tacit has ended."}
    </p>
  );
  return (
    <div>
      <p className="mb-4 text-sm text-ink">Tacit is open to a few teams for now, so new projects need an OK from the person who runs it. You are asked only once.</p>
      <AccessForm onSent={() => void refresh()} />
    </div>
  );
}
