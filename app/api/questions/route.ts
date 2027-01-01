import {after} from "next/server";
import {alertAdmin} from "@/lib/alertEmail";
import {hosted} from "@/lib/hosted";
import {readEmail} from "@/lib/projectAccess";
import {clean,tooMany} from "@/lib/publicForm";
import {refuse,reply} from "@/lib/teamRequest";
import {accessDb} from "@/lib/workspaceDb";

export const runtime="nodejs";
export const dynamic="force-dynamic";

/** A question from anyone. It needs no account and gives no access. */
export async function POST(req:Request){
  if(!hosted()) return refuse("This works on the online site.",404);
  const body=(await req.json().catch(()=>null))??{};
  // People never see this box. Programs that fill in every box do.
  if(body.website) return reply({ok:true});
  if(tooMany(req)) return refuse("Too many messages. Try again in an hour.",429);
  const name=clean(body.name,80),email=readEmail(body.email),message=clean(body.message,1000);
  if(!name) return refuse("Enter your name.");
  if(!email) return refuse("Enter a full email address.");
  if(!message) return refuse("Write your question.");
  if(!await accessDb().askQuestion(name,email,message)) return refuse("The inbox is full right now. Try again in a few days.",503);
  after(()=>alertAdmin({name,email,kind:"question",text:message}));
  return reply({ok:true});
}
