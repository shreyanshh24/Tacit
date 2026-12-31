import {createCipheriv,createDecipheriv,randomBytes} from "node:crypto";
import {hosted} from "./hosted";

const PREFIX="sealed:v1:";
function key(){
  const value=process.env.TACIT_GITHUB_KEY?.trim();
  return value && /^[a-f0-9]{64}$/i.test(value)?Buffer.from(value,"hex"):undefined;
}
// The project is part of the seal, so a token copied to another row will not open.
const context=(project:number)=>Buffer.from("tacit:jira:"+project);

/** Encrypt a Jira token before it is saved. Local setups without a key keep the old form. */
export function sealToken(project:number,token:string){
  const secret=key();
  if(!secret){
    if(hosted()) throw Error("Set TACIT_GITHUB_KEY before connecting Jira.");
    return token;
  }
  const iv=randomBytes(12),cipher=createCipheriv("aes-256-gcm",secret,iv);
  cipher.setAAD(context(project));
  return PREFIX+Buffer.concat([iv,cipher.update(token,"utf8"),cipher.final(),cipher.getAuthTag()]).toString("base64");
}

/** Open a saved token. Tokens saved before encryption are returned as they are. */
export function openToken(project:number,saved:string|null|undefined){
  if(!saved?.startsWith(PREFIX)) return saved ?? null;
  const secret=key();
  if(!secret) throw Error("Cannot read the Jira token. Check TACIT_GITHUB_KEY.");
  try{
    const bytes=Buffer.from(saved.slice(PREFIX.length),"base64");
    const open=createDecipheriv("aes-256-gcm",secret,bytes.subarray(0,12));
    open.setAAD(context(project));
    open.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([open.update(bytes.subarray(12,-16)),open.final()]).toString("utf8");
  }catch{throw Error("Cannot read the Jira token. Connect Jira again.");}
}
