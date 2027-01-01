"use client";

import { useCallback, useEffect, useState } from "react";
import { useSession } from "@/components/SessionProvider";
import { ago } from "@/lib/dates";
import type { AccessPerson, SiteQuestion } from "@/lib/accessStore";

interface Data { people: AccessPerson[]; questions: SiteQuestion[]; aiLimit: number; emails: boolean }

export default function AdminPage() {
  const { admin, refresh } = useSession();
  const [data, setData] = useState<Data | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [asking, setAsking] = useState("");
  const [email, setEmail] = useState("");

  const load = useCallback((signal?: AbortSignal) => fetch("/api/admin", { signal, cache: "no-store" })
    .then(async r => { if (!r.ok) throw new Error(); const d = await r.json(); if (!signal?.aborted) setData(d); })
    .catch(() => { if (!signal?.aborted) setNote({ text: "Could not load the list. Reload to try again.", bad: true }); }), []);
  useEffect(() => {
    if (!admin) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [admin, load]);

  async function send(body: object, done: string) {
    if (busy) return false;
    setBusy(true);
    setNote(null);
    const response = await fetch("/api/admin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const answer = await response?.json().catch(() => null);
    setNote(response?.ok ? { text: done } : { text: answer?.error || "Could not save. Try again.", bad: true });
    setAsking("");
    await load();
    await refresh();
    setBusy(false);
    return !!response?.ok;
  }

  if (!admin) return <p>There is nothing here.</p>;
  const people = data?.people ?? [];
  const pending = people.filter(p => p.status === "pending"), inside = people.filter(p => p.status === "accepted");
  const others = people.filter(p => p.status === "declined" || p.status === "removed");
  return (
    <div>
      <h1 className="archive-heading">Who can use Tacit</h1>
      <p className="page-lede">Accept someone once. Project managers can then create projects, and their teammates join with a project code and never need you.</p>
      {data && !data.emails && <p className="mt-4 text-sm text-warning">Email alerts are off. Add RESEND_API_KEY in Vercel to get an email for each request and question.</p>}
      {note && <p role={note.bad ? "alert" : "status"} className={"mt-4 " + (note.bad ? "text-danger" : "text-ink")}>{note.text}</p>}
      {!data ? <p role="status" className="mt-8 text-muted">Loading…</p> : <>
        <section className="mt-10" aria-label="Waiting for you">
          <h2 className="section-heading">Waiting for you ({pending.length})</h2>
          {!pending.length && <p className="mt-3 text-muted">Nobody is waiting.</p>}
          {pending.length > 0 && <div className="ledger">{pending.map(p => (
            <article key={p.email} className="ledger-row flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 flex-1 basis-72">
                <h3 className="break-words text-foreground"><b>{p.name}</b> <span className="text-sm text-muted">{p.email}</span></h3>
                <p className="mt-1 break-words text-ink">{p.reason}</p>
                <p className="mt-1 text-xs text-muted">Asked {ago(p.createdAt)}{p.signedIn ? ". Google has confirmed this email." : "."}</p>
              </div>
              <div className="flex gap-3">
                <button className="button-main" disabled={busy} onClick={() => send({ action: "accept", email: p.email }, `${p.name} can use Tacit now. Tell them with “Email them” below.`)}>Accept</button>
                <button className="button-quiet" disabled={busy} onClick={() => send({ action: "decline", email: p.email }, `${p.name} was declined.`)}>Decline</button>
              </div>
            </article>
          ))}</div>}
        </section>

        {data.questions.length > 0 && <section className="mt-12" aria-label="Questions">
          <h2 className="section-heading">Questions ({data.questions.length})</h2>
          <div className="ledger">{data.questions.map(q => (
            <article key={q.id} className="ledger-row flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 flex-1 basis-72">
                <h3 className="break-words text-foreground"><b>{q.name}</b> <span className="text-sm text-muted">{q.email}</span></h3>
                <p className="mt-1 break-words text-ink">{q.message}</p>
                <p className="mt-1 text-xs text-muted">Sent {ago(q.createdAt)}</p>
              </div>
              <div className="flex gap-3">
                <a className="button-quiet" href={mail(q.email, "Your question about Tacit", `Hi ${q.name},\n\n\n\nYou asked:\n${q.message}`)}>Reply</a>
                <button className="button-quiet" disabled={busy} onClick={() => send({ action: "answered", id: q.id }, `${q.name}'s question is done.`)}>Mark as done</button>
              </div>
            </article>
          ))}</div>
        </section>}

        <section className="mt-12" aria-label="Has access">
          <h2 className="section-heading">Has access ({inside.length})</h2>
          <form className="mt-4 flex max-w-xl flex-wrap items-end gap-3" onSubmit={async event => {
            event.preventDefault();
            if (await send({ action: "add", email }, `${email} can use Tacit now.`)) setEmail("");
          }}>
            <label className="min-w-0 flex-1 basis-60 text-xs text-muted">Let someone in without a request
              <input type="email" required className="field mt-1" value={email} onChange={e => setEmail(e.target.value)} placeholder="name@gmail.com" />
            </label>
            <button className="button-quiet" disabled={busy || !email.trim()}>Add</button>
          </form>
          {inside.length > 0 && <div className="ledger">{inside.map(p => (
            <article key={p.email} className="ledger-row flex flex-wrap items-center justify-between gap-4">
              <div className="min-w-0 flex-1 basis-72">
                <h3 className="break-words text-foreground"><b>{p.name}</b> <span className="text-sm text-muted">{p.email}</span></h3>
                <p className="text-xs text-muted">{p.signedIn ? `${p.projects} of ${p.projectLimit} projects. ${p.aiToday} of ${data.aiLimit} AI uses today.` : "Has not signed in yet."}</p>
              </div>
              {asking === p.email ? <div className="flex flex-wrap items-center gap-3">
                <span className="text-sm text-ink">Remove {p.name}? Their projects close for their whole team. Nothing is deleted.</span>
                <button className="button-quiet text-danger" disabled={busy} onClick={() => send({ action: "remove", email: p.email }, `${p.name} no longer has access.`)}>Remove</button>
                <button className="button-quiet" onClick={() => setAsking("")}>Cancel</button>
              </div> : <div className="flex flex-wrap items-center gap-4">
                <label className="flex items-center gap-2 text-sm text-muted">Projects
                  <select className="field field-short" style={{ minWidth: "5rem" }} value={p.projectLimit} disabled={busy}
                    onChange={e => send({ action: "limit", email: p.email, projects: Number(e.target.value) }, `${p.name} can have ${e.target.value} projects.`)}>
                    {[...new Set([1, 3, 5, 10, 20, p.projectLimit])].sort((a, b) => a - b).map(n => <option key={n} value={n}>{n}</option>)}
                  </select>
                </label>
                <a className="button-quiet" href={welcome(p)}>Email them</a>
                <button className="text-sm text-muted underline" onClick={() => setAsking(p.email)}>Remove</button>
              </div>}
            </article>
          ))}</div>}
        </section>

        {others.length > 0 && <section className="mt-12" aria-label="Declined or removed">
          <h2 className="section-heading">Declined or removed ({others.length})</h2>
          <div className="ledger">{others.map(p => (
            <article key={p.email} className="ledger-row flex flex-wrap items-center justify-between gap-4">
              <h3 className="break-words text-foreground">{p.name} <span className="text-sm text-muted">{p.email}, {p.status}</span></h3>
              <button className="button-quiet" disabled={busy} onClick={() => send({ action: "accept", email: p.email }, `${p.name} can use Tacit now.`)}>Let in</button>
            </article>
          ))}</div>
        </section>}
      </>}
    </div>
  );
}

/** Opens the admin's own mail app with the message written, so no email domain is needed. */
const mail = (to: string, subject: string, body: string) =>
  `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
const welcome = (p: AccessPerson) => mail(p.email, "You're in: Tacit",
  `Hi ${p.name},\n\nYou can use Tacit now. Open it here with this Google email:\n${window.location.origin}/app\n\nYou can look around the sample project first, or create your own.\n\nReply here if anything is confusing or broken.`);
