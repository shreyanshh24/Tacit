import {randomInt} from "node:crypto";
import {newCode,readEmail,showCode} from "@/lib/projectAccess";
import {demoMode,getSession,inSample} from "@/lib/session";
import {refuse,reply,signedIn} from "@/lib/teamRequest";
import {teamDb} from "@/lib/workspaceDb";

export const runtime="nodejs";
export const dynamic="force-dynamic";

const notOwner=()=>refuse("Only the project owner can do this.",403);

/** Everyone in the active project. The owner also gets emails, the code and what is waiting. */
export async function GET(){
  const {projectId,memberId}=await getSession({ sample: true });
  if(!projectId || !memberId) return refuse("Select a project first.",401);
  const demo=await demoMode();
  const owner=await teamDb().manage(projectId,memberId);
  const everyone=await teamDb().people(projectId,!!owner);
  // People looking at the sample never see each other.
  const people=await inSample({teamId:null,memberId,projectId})?everyone.filter(p=>p.owner || p.id===memberId):everyone;
  return reply({people,you:memberId,
    owner:owner && !demo?{...owner,code:owner.code && showCode(owner.code)}:null});
}

export async function POST(req:Request){
  const session=await signedIn();
  if(session instanceof Response) return session;
  const {projectId,memberId}=session;
  if(!projectId) return refuse("Select a project first.",401);
  const body=(await req.json().catch(()=>null))??{};
  const store=teamDb();
  const target=Number.isSafeInteger(body.id) && body.id>0?body.id as number:null;

  if(body.action==="code") return await store.setCode(projectId,memberId,newCode(randomInt))?reply({ok:true}):notOwner();
  if(body.action==="invite" || body.action==="uninvite"){
    const email=readEmail(body.email);
    if(!email) return refuse("Enter a full email address.");
    if(body.action==="uninvite") return await store.uninvite(projectId,memberId,email)?reply({ok:true}):notOwner();
    const result=await store.invite(projectId,memberId,email);
    if(!result) return notOwner();
    return "error" in result?refuse(result.error,409):reply(result);
  }
  if(!target) return refuse("Invalid request.");
  if(body.action==="approve" || body.action==="decline"){
    const result=await store.decide(projectId,memberId,target,body.action==="approve");
    if(!result) return notOwner();
    return "error" in result?refuse(String(result.error),409):reply({ok:true});
  }
  if(body.action==="remove") return await store.remove(projectId,memberId,target)?reply({ok:true}):refuse("You cannot remove this person.",403);
  return refuse("Invalid action.");
}
