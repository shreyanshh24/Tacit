import {after} from "next/server";
import {alertAdmin} from "@/lib/alertEmail";
import {hosted} from "@/lib/hosted";
import {clean,tooMany} from "@/lib/publicForm";
import {getSession} from "@/lib/session";
import {refuse,reply} from "@/lib/teamRequest";
import {accessDb,teamDb} from "@/lib/workspaceDb";

export const runtime="nodejs";
export const dynamic="force-dynamic";

/** Ask to use Tacit. Google has already confirmed the name and email, so only the reason is taken from the page. */
export async function POST(req:Request){
  if(!hosted()) return refuse("This works on the online site. On your own computer, you already have access.",404);
  const {memberId}=await getSession();
  const home=memberId?await teamDb().home(memberId):undefined;
  if(!home?.email) return refuse("Sign in with Google first.",401);
  if(tooMany(req)) return refuse("Too many requests. Try again in an hour.",429);
  const reason=clean(((await req.json().catch(()=>null))??{}).reason,500);
  if(!reason) return refuse("Write a line about what you want to use Tacit for.");
  const person={email:home.email.toLowerCase(),name:home.name};
  const result=await accessDb().request(person.email,person.name,reason);
  if(result==="full") return refuse("Too many people are waiting right now. Try again in a few days.",503);
  if(result==="new") after(()=>alertAdmin({...person,kind:"access",text:reason}));
  return reply({ok:true});
}
