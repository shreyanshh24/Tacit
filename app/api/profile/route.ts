import {JOBS} from "@/lib/projectAccess";
import {refuse,reply,signedIn} from "@/lib/teamRequest";
import {teamDb} from "@/lib/workspaceDb";

export const runtime="nodejs";
export const dynamic="force-dynamic";

/** What people call you and what you do. Only a project manager can create projects. */
export async function PUT(req:Request){
  const session=await signedIn();
  if(session instanceof Response) return session;
  const body=await req.json().catch(()=>null);
  const name=typeof body?.name==="string"?body.name.trim().replace(/\s+/g," "):"";
  if(!name || name.length>80) return refuse("Enter a name of up to 80 characters.");
  if(!JOBS.includes(body.job)) return refuse("Pick what you do.");
  await teamDb().saveProfile(session.memberId,name,body.job);
  return reply({ok:true});
}
