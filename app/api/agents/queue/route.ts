import {getSession} from "@/lib/session";
import {usingPostgres} from "@/lib/databaseMode";
import {primaryPool,pinned} from "@/lib/postgresPrimary";
import {agentQueue} from "@/lib/agents/queue";
import {repositoryForProject} from "@/lib/projectRepository";

export const dynamic="force-dynamic";
const error=(status:number)=>Response.json({error:"Queue action unavailable"},{status});
function queue(){
  const pool=primaryPool();
  return agentQueue(pool,pinned(pool));
}

export async function GET(){
  const {projectId}=await getSession();
  if(!projectId) return error(403);
  if(!usingPostgres()) return Response.json({enabled:false});
  try{
    return Response.json({enabled:true,...await queue().monitor(projectId)},{headers:{"Cache-Control":"private, no-store"}});
  }catch{return error(503);}
}

export async function POST(req:Request){
  const {projectId}=await getSession();
  if(!projectId) return error(403);
  if(!usingPostgres()) return error(409);
  if(req.headers.get("content-type")?.split(";")[0]!=="application/json") return error(400);
  const data=await req.json().catch(()=>null);
  if(!Number.isSafeInteger(data?.runId)||data.runId<1) return error(400);
  try{
    if(data.action==="cancel"){
      return await queue().cancel(projectId,data.runId)?Response.json({ok:true}):error(409);
    }
    if(data.action!=="retry"||data.confirmed!==true) return error(400);
    const repo=await repositoryForProject(projectId);
    const runId=await queue().retry(projectId,data.runId,repo??null);
    return runId?Response.json({runId}):error(409);
  }catch{return error(503);}
}
