import {dailyAiLimit,isAdmin} from "@/lib/access";
import {hosted} from "@/lib/hosted";
import {readEmail} from "@/lib/projectAccess";
import {getSession} from "@/lib/session";
import {refuse,reply} from "@/lib/teamRequest";
import {accessDb,teamDb} from "@/lib/workspaceDb";

export const runtime="nodejs";
export const dynamic="force-dynamic";

/** Checked on every request against the email Google verified. */
async function admin(){
  if(!hosted()) return false;
  const {memberId}=await getSession();
  return !!memberId && isAdmin((await teamDb().home(memberId))?.email);
}
const notFound=()=>refuse("Not found.",404);

/** Who asked and who has access. It holds counts only, never anyone's decisions or chats. */
export async function GET(){
  if(!await admin()) return notFound();
  const [people,questions]=await Promise.all([accessDb().people(),accessDb().questions()]);
  return reply({people,questions,aiLimit:dailyAiLimit(),emails:!!process.env.RESEND_API_KEY});
}

export async function POST(req:Request){
  if(!await admin()) return notFound();
  const body=(await req.json().catch(()=>null))??{};
  const email=readEmail(body.email),store=accessDb();
  if(body.action==="answered") return typeof body.id==="string" && await store.answered(body.id)?reply({ok:true}):refuse("That question no longer exists.",404);
  if(!email) return refuse("Enter a full email address.");
  if(isAdmin(email)) return refuse("The admin always has access.");
  if(body.action==="add"){ await store.add(email); return reply({ok:true}); }
  const status=({accept:"accepted",decline:"declined",remove:"removed"} as const)[body.action as "accept"];
  if(status) return await store.decide(email,status)?reply({ok:true}):refuse("That request no longer exists.",404);
  if(body.action==="limit" && Number.isSafeInteger(body.projects) && body.projects>=1 && body.projects<=50)
    return await store.limit(email,body.projects)?reply({ok:true}):refuse("That person no longer exists.",404);
  return refuse("Invalid action.");
}
