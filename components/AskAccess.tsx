"use client";

import { useEffect, useState } from "react";
import { useSession } from "./SessionProvider";

/** One small form: it sends its fields to `url`. */
function SendForm({ url, button, children, onSent }: { url: string; button: string; children: React.ReactNode; onSent: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    const response = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))),
    }).catch(() => null);
    if (response?.ok) onSent();
    else setError((await response?.json().catch(() => null))?.error || "Could not send it. Try again.");
    setBusy(false);
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      {children}
      <button className="button-main" disabled={busy}>{busy ? "Sending…" : button}</button>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </form>
  );
}

/** For visitors who only want to know something. It needs no account. */
export function QuestionForm() {
  const { member } = useSession();
  const [sent, setSent] = useState(false);
  if (sent) return <p role="status" className="border-y border-line py-5 text-ink"><b className="text-foreground">Question sent.</b> I&apos;ll answer by email.</p>;
  return (
    <SendForm url="/api/questions" button="Send question" onSent={() => setSent(true)}>
      <label className="block text-xs text-muted">Your name
        <input key={member?.id} name="name" required maxLength={80} autoComplete="name" defaultValue={member?.name} className="field mt-1" />
      </label>
      <label className="block text-xs text-muted">Your email
        <input key={member?.id} name="email" type="email" required maxLength={254} autoComplete="email" defaultValue={member?.email ?? ""} className="field mt-1" />
      </label>
      <label className="block text-xs text-muted">Your question
        <textarea name="message" required maxLength={1000} rows={4} className="field mt-1" />
      </label>
      <div hidden aria-hidden="true"><input name="website" tabIndex={-1} autoComplete="off" /></div>
    </SendForm>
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
      <SendForm url="/api/access" button="Ask for access" onSent={() => void refresh()}>
        <label className="block text-xs text-muted">What would you use Tacit for?
          <textarea name="reason" required maxLength={500} rows={3} className="field mt-1" />
        </label>
      </SendForm>
    </div>
  );
}
