import {demoMode,getSession} from "./session";

const headers={"Cache-Control":"no-store"};
export const reply=(body:unknown,status=200)=>Response.json(body,{status,headers});
export const refuse=(error:string,status=400)=>reply({error},status);

/** Team access needs verified people, so the local demo identities never reach it. */
export async function signedIn(){
  if(await demoMode()) return refuse("Teams need Google sign-in.",403);
  const session=await getSession();
  if(!session.memberId) return refuse("Sign in first.",401);
  return {...session,memberId:session.memberId};
}
