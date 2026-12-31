import {readCode} from "@/lib/projectAccess";
import {refuse,reply,signedIn} from "@/lib/teamRequest";
import {teamDb} from "@/lib/workspaceDb";

export const runtime="nodejs";
export const dynamic="force-dynamic";

// Codes have 31^8 combinations. This stops anyone from guessing at speed.
const tries=new Map<number,number[]>();
function tooMany(account:number,now=Date.now()){
  const recent=(tries.get(account)??[]).filter(t=>now-t<600_000);
  if(tries.size>5000) tries.clear();
  tries.set(account,[...recent,now]);
  return recent.length>=10;
}

/** Invites and requests waiting for the signed-in person. */
export async function GET(){
  const session=await signedIn();
  if(session instanceof Response) return session;
  return reply(await teamDb().inbox(session.memberId));
}

/** Ask to join with a project code. */
export async function POST(req:Request){
  const session=await signedIn();
  if(session instanceof Response) return session;
  const home=await teamDb().home(session.memberId);
  if(!home || tooMany(home.memberId)) return refuse("Too many tries. Wait ten minutes and try again.",429);
  const code=readCode((await req.json().catch(()=>null))?.code);
  if(!code) return refuse("A code looks like TACIT-7K4M-Q2WX.");
  const result=await teamDb().ask(session.memberId,code);
  return "error" in result?refuse(result.error,404):reply(result);
}

/** Accept or decline an invite, or take back a request. */
export async function PATCH(req:Request){
  const session=await signedIn();
  if(session instanceof Response) return session;
  const {projectId,action}=(await req.json().catch(()=>null))??{};
  if(!Number.isSafeInteger(projectId) || projectId<=0) return refuse("Invalid project.");
  if(action==="withdraw") await teamDb().withdraw(session.memberId,projectId);
  else if(action==="accept" || action==="decline"){
    const failed=await teamDb().answerInvite(session.memberId,projectId,action==="accept");
    if(failed) return refuse(failed.error,409);
  }else return refuse("Invalid action.");
  return reply({ok:true});
}
