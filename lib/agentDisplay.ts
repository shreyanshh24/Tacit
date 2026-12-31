export function triggerLabel(trigger:string|null,parent?:string|number|null,legacyWatcher=false){
  if(parent) return "Retry";
  if(trigger==="watcher"||legacyWatcher) return "Automatic · PR watcher";
  if(trigger==="scan") return "Manual · Folder scan";
  if(trigger==="schedule") return "Scheduled";
  return trigger==="manual"?"Manual":"Unknown trigger";
}

export function serviceLabel(online:number,draining:number){
  return online?"Execution service available":draining?"Execution service stopping":"Execution service offline";
}

export function failureReason(result:string,log:string){
  const message=result+" "+log;
  // A transcript may mention other providers in filenames or tool output.
  const source=result.match(/\b(claude|antigravity)\b/i)?.[1]??
    log.match(/Starting (claude|antigravity)\b/i)?.[1];
  const provider=source?.toLowerCase()==="antigravity"?"Antigravity":source?"Claude":"Provider";
  if(/missing GOOGLE_API_KEY/i.test(result)) return "Gemini API key missing on the worker.";
  if(/OAuth session expired|authentication required|sign.in required|not logged in|failed to authenticate/i.test(message))
    return provider+" sign-in required. Reconnect on the worker before retrying.";
  if(/not installed|ENOENT/i.test(result)) return provider+" CLI not installed or unavailable on the worker.";
  if(/account check unavailable/i.test(result)) return provider+" account check unavailable. Check connectivity before retrying.";
  if(/No GitHub repository assigned/i.test(result)) return "No GitHub repository assigned. Check project Settings.";
  if(/repository changed/i.test(result)) return "Repository changed. Start a new run.";
  if(/worker interrupted/i.test(result)) return "Worker interrupted. Check external actions before retrying.";
  if(/three attempts/i.test(result)) return "Worker could not start after three attempts.";
  if(/timed out|timeout/i.test(result)) return "The operation timed out. Check the run log.";
  return "Run failed. Open the run for details.";
}

type Summary={id:number;status:string};
export function cardRun<T extends Summary>(cached:T|null,updates:Summary[]){
  const latest=updates.reduce<Summary|undefined>((best,r)=>!best||r.id>best.id?r:best,undefined);
  if(!latest||(cached&&cached.id>latest.id)) return cached;
  if(cached&&cached.id===latest.id) return {...cached,status:latest.status};
  return {id:latest.id,status:latest.status,result:null,pr_ref:null,jira_ref:null};
}
