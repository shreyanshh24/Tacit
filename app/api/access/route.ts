import {after} from "next/server";
import {hosted} from "@/lib/hosted";
import {alertAdmin} from "@/lib/alertEmail";
import {readEmail} from "@/lib/projectAccess";
import {getSession} from "@/lib/session";
import {refuse,reply} from "@/lib/teamRequest";
import {accessDb,teamDb} from "@/lib/workspaceDb";

export const runtime="nodejs";
export const dynamic="force-dynamic";

// Anyone can reach this form. The list of waiting people is capped in the database too.
const tries=new Map<string,number[]>();
function tooMany(from:string,now=Date.now()){
  const recent=(tries.get(from)??[]).filter(t=>now-t<3_600_000);
  if(tries.size>5000) tries.clear();
  tries.set(from,[...recent,now]);
  return recent.length>=5;
}
const clean=(value:unknown,max:number)=>typeof value==="string"?value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g," ").trim().slice(0,max):"";

/** Ask to use Tacit. The answer never says whether an email is already known. */
export async function POST(req:Request){
  if(!hosted()) return refuse("This works on the online site. On your own computer, just sign in.",404);
  const body=(await req.json().catch(()=>null))??{};
  // People never see this box. Programs that fill in every box do.
  if(body.website) return reply({ok:true});
  if(tooMany(req.headers.get("x-real-ip")??req.headers.get("x-forwarded-for")?.split(",")[0].trim()??"unknown"))
    return refuse("Too many requests. Try again in an hour.",429);
  const session=await getSession();
  const home=session.memberId?await teamDb().home(session.memberId):undefined;
  // Google already told us who a signed-in person is.
  const email=home?.email?.toLowerCase()??readEmail(body.email);
  const name=home?.name??clean(body.name,80);
  const reason=clean(body.reason,500);
  if(!name) return refuse("Enter your name.");
  if(!email) return refuse("Enter a full email address.");
  if(!reason) return refuse("Write a line about what you want to use Tacit for.");
  const result=await accessDb().request(email,name,reason);
  if(result==="full") return refuse("Too many people are waiting right now. Try again in a few days.",503);
  if(result==="new") after(()=>alertAdmin({email,name,reason}).catch(e=>console.warn("[tacit] admin email failed:",(e as Error).message)));
  return reply({ok:true});
}
