import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {childEnvironment} from "../childEnvironment";

const run=promisify(execFile);
const probe=async(binary:string,args:string[])=>{
  const {stdout}=await run(binary,args,{timeout:12000,windowsHide:true,env:childEnvironment(),maxBuffer:256*1024});
  return stdout;
};
export async function preflight(name:string,check=probe){
  const agy=name==="antigravity";
  if(!agy&&name!=="claude") throw Error("Unknown agent provider");
  const label=agy?"Antigravity":"Claude";
  const binary=agy?(process.env.AGY_BIN||"agy"):(process.env.CLAUDE_BIN||"claude");
  let output:string;
  try{
    output=await check(binary,agy?["usage","--json"]:["auth","status","--json"]);
  }catch(error){
    const e=error as {code?:string;stdout?:string;stderr?:string;message?:string};
    if(e.code==="ENOENT") throw Error(label+" CLI not installed on worker");
    output=[e.stdout,e.stderr,e.message].join(" ");
    if(!/loggedIn"\s*:\s*false|authentication required|sign.in required|not logged in|unauthenticated|OAuth session expired|please log in|please login/i.test(output))
      throw Error(label+" account check unavailable");
    throw Error(label+" sign-in required");
  }
  let data;
  try{data=JSON.parse(output);}catch{throw Error(label+" account check unavailable");}
  if(data?.loggedIn===false||/not logged in|authentication required|sign.in required|unauthenticated/i.test(String(data?.response)))
    throw Error(label+" sign-in required");
  if(agy?(!data||typeof data!=="object"||(data.status!=="SUCCESS"&&!data.quota)):data?.loggedIn!==true)
    throw Error(label+" account check unavailable");
}
