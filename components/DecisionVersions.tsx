"use client";

import React, { useState } from "react";
import { shortDate } from "@/lib/dates";

export interface VersionedDecision {
  id: number;
  title: string | null;
  decision: string | null;
  version: number;
  replaces: number | null;
  supersededBy: number | null;
  changedBy: number | null;
  changedByName: string | null;
  changedAt: string | null;
  changeReason: string | null;
  sourceReview?: unknown[];
}

const field = "field";

export default function DecisionVersions({item, decisions, reload, threaded = false}: {
  item: VersionedDecision;
  decisions: VersionedDecision[];
  reload: () => Promise<void>;
  /** The page already shows the earlier versions and why they changed. */
  threaded?: boolean;
}) {
  const [open,setOpen] = useState(false);
  const [target,setTarget] = useState("");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const canEdit = !item.supersededBy && !item.sourceReview?.length && item.decision?.trim();
  const options = open ? decisions.filter(d => d.id !== item.id && !d.replaces &&
    !d.supersededBy && !d.sourceReview?.length && d.decision?.trim()) : [];
  const selected = options.find(d=>String(d.id) === target);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/decisions/versions",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body: JSON.stringify({id:item.id,reason:data.get("reason"),...(target
          ? {replacementId:Number(target)} : {title:data.get("title"),text:data.get("text")})}),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not save this version.");
      setOpen(false);
      window.history.replaceState(null,"","/decisions?decision="+result.decisionId);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save this version.");
    } finally {
      setBusy(false);
    }
  }

  return <div className="mt-3 text-xs text-muted">
    <div className="flex flex-wrap items-center gap-3">
      {!threaded ? <span>Version {item.version} · #{item.id}</span> : item.version > 1 && <span>Version {item.version}</span>}
      {!threaded && item.replaces && <a className="text-accent underline" href={"/decisions?decision="+item.replaces}>
        Replaces #{item.replaces}
      </a>}
      {item.supersededBy
        ? <a className="text-accent underline" href={"/decisions?decision="+item.supersededBy}>
            Superseded by #{item.supersededBy}
          </a>
        : null}
      {canEdit && !open && <button className="text-accent underline" onClick={()=>{
        setOpen(true); setError(""); setTarget("");
      }}>{threaded ? "Change this decision" : "New version"}</button>}
    </div>
    {!threaded && item.changedAt && <p className="mt-2 break-words">
      {item.changedByName || "Member #"+item.changedBy} · <time dateTime={item.changedAt}>{shortDate(item.changedAt)}</time> · {item.changeReason}
    </p>}
    {canEdit && open && <form onSubmit={save} className="mt-3 space-y-3 rounded-lg border border-line-strong p-4">
      <p>Agents will use the replacement for this decision’s tickets. Earlier versions and their citations stay in the log.</p>
      <label className="block">Replacement
        <select className={field} value={target} onChange={e=>setTarget(e.target.value)}>
          <option value="">Write a new decision</option>
          {options.map(d=><option key={d.id} value={d.id}>#{d.id} · {d.title || d.decision?.slice(0,80)}</option>)}
        </select>
      </label>
      {target ? <p className="text-sm text-foreground">{selected?.decision}</p> : <>
        <label className="block">Title
          <input className={field} name="title" defaultValue={item.title ?? ""} maxLength={200} required />
        </label>
        <label className="block">New decision
          <textarea className={field} name="text" rows={3} maxLength={4000} required />
        </label>
      </>}
      <label className="block">Why is this changing?
        <input className={field} name="reason" maxLength={500} required />
      </label>
      {error && <p role="alert" className="text-danger">{error}</p>}
      <div className="flex items-center gap-4">
        <button type="submit" disabled={busy || (!!target && !selected)} className="rounded-full border border-line-strong px-3 py-2 text-accent">
          {busy ? "Saving…" : "Replace decision #"+item.id}
        </button>
        <button type="button" disabled={busy} onClick={()=>setOpen(false)}>Cancel</button>
      </div>
    </form>}
  </div>;
}
