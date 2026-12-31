"use client";

import { useCallback, useEffect, useState } from "react";
import { projectTeam, teamChanged, type ProjectTeam } from "@/lib/projectTeam";
import { useSession } from "./SessionProvider";

const initials = (name: string) => name.split(" ").map(p => p[0]).slice(0, 2).join("").toUpperCase();

export default function ProjectPeople() {
  const { project, refresh, demo } = useSession();
  const [team, setTeam] = useState<ProjectTeam | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(0);
  const [email, setEmail] = useState("");
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);

  const load = useCallback((signal?: AbortSignal) => projectTeam(signal)
    .then(t => { if (!signal?.aborted) { setTeam(t); setFailed(false); } })
    .catch(() => { if (!signal?.aborted) setFailed(true); }), []);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function send(body: object, done = "") {
    if (busy) return false;
    setBusy(true);
    setNote(null);
    try {
      const response = await fetch("/api/project-team", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || "Something went wrong. Try again.");
      if (done) setNote({ text: data?.status === "joined" ? "They had already asked, so they are in now." : done });
      return true;
    } catch (e) {
      setNote({ text: (e as Error).message, bad: true });
      return false;
    } finally {
      setBusy(false);
      await load();
      teamChanged();
    }
  }
  async function remove(id: number) {
    if (!await send({ action: "remove", id })) return;
    setAsking(0);
    if (id === team?.you) await refresh();
  }

  const owner = team?.owner;
  return (
    <section className="mb-10" aria-label="People">
      <h2 className="section-heading">
        {failed ? <span role="alert">Could not load members. Reload to try again.</span> : `Members (${team?.people.length ?? 0})`}
      </h2>

      {!!owner?.requests.length && (
        <div className="ledger" aria-label="Requests to join">
          {owner.requests.map(r => (
            <div key={r.accountId} className="ledger-row flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-foreground"><b>{r.name}</b> wants to join</p>
                <p className="text-xs text-muted">{[r.job, r.email].filter(Boolean).join(" · ")}</p>
              </div>
              <div className="flex gap-3">
                <button className="button-main" disabled={busy} onClick={() => send({ action: "approve", id: r.accountId }, `${r.name} is in the project now.`)}>Let in</button>
                <button className="button-quiet" disabled={busy} onClick={() => send({ action: "decline", id: r.accountId })}>Decline</button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="ledger">
        {team?.people.map(person => {
          const self = person.id === team.you;
          return (
            <div key={person.id} className="ledger-row flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <span className="person" aria-hidden="true">{initials(person.name)}</span>
                <div className="min-w-0">
                  <p className="text-foreground">{person.name} {self && <span className="text-xs text-muted">(you)</span>}</p>
                  <p className="break-words text-xs text-muted">{[person.owner && "Owner", person.job, person.email].filter(Boolean).join(" · ") || "Member"}</p>
                </div>
              </div>
              {!demo && person.guest && (self || owner) && (asking === person.id ? (
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-sm text-ink">{self ? `Leave ${project?.name}?` : "Remove them? Their decisions and notes stay."}</span>
                  <button className="button-quiet text-danger" disabled={busy} onClick={() => remove(person.id)}>{self ? "Leave" : "Remove"}</button>
                  <button className="button-quiet" disabled={busy} onClick={() => setAsking(0)}>Cancel</button>
                </div>
              ) : <button className="text-sm text-muted underline" onClick={() => setAsking(person.id)}>{self ? "Leave project" : "Remove"}</button>)}
            </div>
          );
        })}
      </div>

      {owner && (
        <div className="mt-6 space-y-6">
          <div>
            <h3 className="font-semibold text-foreground">Project code</h3>
            <p className="text-sm text-muted">Anyone with this code can ask to join. You decide who gets in.</p>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              {owner.code && <code className="project-code">{owner.code}</code>}
              {owner.code && <button className="button-quiet" onClick={() => navigator.clipboard.writeText(owner.code!)
                .then(() => setNote({ text: "Code copied." })).catch(() => setNote({ text: "Could not copy. Select the code instead.", bad: true }))}>Copy</button>}
              <button className="button-quiet" disabled={busy} onClick={() => send({ action: "code" }, owner.code ? "New code made. The old one no longer works." : "")}>{owner.code ? "Make a new one" : "Create a code"}</button>
            </div>
          </div>
          <form onSubmit={async event => {
            event.preventDefault();
            if (await send({ action: "invite", email }, "Invited. They will see it when they sign in with that Google account.")) setEmail("");
          }}>
            <label className="block font-semibold text-foreground" htmlFor="invite-email">Invite by email</label>
            <p className="text-sm text-muted">Use the address of their Google account. Tacit does not send an email, so tell them to sign in.</p>
            <div className="mt-2 flex gap-3">
              <input id="invite-email" type="email" required className="field min-w-0 flex-1" value={email} onChange={e => setEmail(e.target.value)} placeholder="name@company.com" />
              <button className="button-main" disabled={busy || !email.trim()}>Invite</button>
            </div>
          </form>
          {owner.invites.length > 0 && (
            <ul aria-label="Open invites" className="text-sm text-ink">
              {owner.invites.map(address => (
                <li key={address} className="flex justify-between gap-3 py-1.5">
                  <span className="min-w-0 break-words">{address} <span className="text-muted">invited</span></span>
                  <button className="text-muted underline" disabled={busy} onClick={() => send({ action: "uninvite", email: address })}>Take back</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {note && <p role={note.bad ? "alert" : "status"} className={"mt-4 text-sm " + (note.bad ? "text-danger" : "text-ink")}>{note.text}</p>}
    </section>
  );
}
