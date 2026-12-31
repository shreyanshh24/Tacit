"use client";
import {useEffect,useRef,useState} from "react";
import {serviceLabel} from "@/lib/agentDisplay";
import Link from "next/link";
import Chevron from "./Chevron";
import {StatusBadge} from "./agentUi";

export type QueueRun={id:number;agent_id:number;name:string;status:string;enqueued_at:string|null;
  origin:string;reason:string|null;
  depth:number;parent_id:string|null;attempts:number|null;retryable:boolean};
type Snapshot={enabled:boolean;online:number;draining:number;stale:number;last_seen:string|null;
  queued:number;running:number;runs:QueueRun[]};

export default function JobQueue({onChange,onSnapshot}:{onChange:()=>void;onSnapshot:(runs:QueueRun[])=>void}){
  const previous=useRef<string|undefined>(undefined);
  const [data,setData]=useState<Snapshot>();
  const [offline,setOffline]=useState(false);
  const [revision,refresh]=useState(0);
  const [pending,setPending]=useState(false);
  const [confirm,setConfirm]=useState<number>();
  const [notice,setNotice]=useState("");
  const [expanded,setExpanded]=useState(false);
  const [open,setOpen]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function poll(){
      try{
        const response=await fetch("/api/agents/queue",{signal:controller.signal,cache:"no-store"});
        if(!response.ok) throw Error();
        const value=await response.json();
        if(controller.signal.aborted) return;
        setData(value);
        setOffline(false);
        if(!value.enabled) return;
        onSnapshot(value.runs);
        const key=value.runs.map((r:QueueRun)=>r.id+"-"+r.status).join(",");
        if(previous.current!==undefined && previous.current!==key) onChange();
        previous.current=key;
      }catch{
        if(controller.signal.aborted) return;
        setOffline(true);
      }
      timer=setTimeout(poll,4000);
    }
    void poll();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[revision,onSnapshot,onChange]);

  async function act(runId:number,action:"retry"|"cancel"){
    setPending(true);
    setNotice("");
    try{
      const res=await fetch("/api/agents/queue",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action,runId,confirmed:confirm===runId})});
      if(!res.ok) throw Error();
      const result=await res.json();
      setNotice(action==="retry"?"Queued run #"+result.runId:"Cancellation requested for #"+runId);
    }catch{setNotice("Could not update this run. Check its status and project repository.");}
    finally{setPending(false);setConfirm(undefined);refresh(n=>n+1);}
  }
  if(offline) return <p role="alert" className="mt-6 text-sm text-muted">Queue unavailable. Reconnecting…</p>;
  if(!data?.enabled) return null;
  const visible=open?data.runs.slice(0,expanded?50:4):[];
  const failed=data.runs.filter(r=>r.retryable).length;
  return <section aria-label="Job queue" className="job-queue text-sm">
    <button type="button" aria-expanded={open} className="queue-line" onClick={()=>setOpen(!open)}>
      <span className="font-semibold text-foreground">Job queue</span>
      <span className={data.online?undefined:"text-warning"}>{serviceLabel(data.online,data.draining)}</span>
      <span>{data.running} running, {data.queued} waiting</span>
      {failed>0&&<span>{failed} can be retried</span>}
      <Chevron open={open}/>
    </button>
    {open&&<><p className="mt-1 text-xs text-muted">The execution service is shared across projects. Only this project’s runs appear here.</p>
    <details className="mt-2 text-xs text-muted">
      <summary className="cursor-pointer">Service health</summary>
      <p>{data.online} online · {data.draining} draining · {data.stale} stale
        {data.last_seen && " · Last heartbeat "+new Date(data.last_seen).toLocaleTimeString()}</p>
    </details></>}
    {!data.online && <p className="mt-2 text-xs text-muted">Jobs will wait for a worker. Start one with <code>npm run worker</code>.</p>}
    {visible.map(r=><div key={r.id} className="mt-3 border-t border-line pt-3">
      <div className="flex flex-wrap items-center gap-3">
        <Link className="mr-auto hover:underline" href={"/agents/"+r.agent_id+"?runId="+r.id}>
          {r.name} <span className="text-muted">#{r.id}</span>
        </Link>
        <span className="text-xs text-muted">{r.origin}</span>
        <StatusBadge status={r.status}/>
        {["queued","running"].includes(r.status)&&r.enqueued_at&&
          <button disabled={pending} className="text-warning" onClick={()=>act(r.id,"cancel")}>Cancel</button>}
        {r.retryable && <button disabled={pending} className="text-ink underline" onClick={()=>setConfirm(r.id)}>Retry</button>}
      </div>
      {r.parent_id&&<p className="text-xs text-muted">Retry {r.depth} of 2 · Previous run #{r.parent_id}</p>}
      {r.reason&&<p className="mt-1 text-xs text-warning">{r.reason}</p>}
      {r.enqueued_at&&<p className="text-xs text-muted">Queued {new Date(r.enqueued_at).toLocaleString()} · Claims {r.attempts}/3</p>}
      {r.status==="cancelling"&&<p className="text-xs text-muted">Waiting for the current step to finish.</p>}
      {confirm===r.id&&r.retryable&&<div className="mt-2 text-xs">
        <p>Check GitHub and Jira first. Retrying may repeat external actions.</p>
        <div className="mt-2 flex gap-4">
          <button disabled={pending} onClick={()=>act(r.id,"retry")} className="font-semibold">Confirm retry</button>
          <button disabled={pending} onClick={()=>setConfirm(undefined)}>Keep original</button>
        </div>
      </div>}
    </div>)}
    {open&&data.runs.length>4&&<button className="mt-3 text-xs underline" onClick={()=>setExpanded(!expanded)}>
      {expanded?"Show fewer":"Show "+data.runs.length+" runs"}</button>}
    <p role="status" className="mt-2 text-xs text-muted">{notice}</p>
  </section>;
}
