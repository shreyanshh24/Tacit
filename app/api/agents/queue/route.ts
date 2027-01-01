import {spendAi} from "@/lib/aiAllowance";
import {getSession} from "@/lib/session";
import {AiLimitError,REVIEW_COST} from "@/lib/access";
import {usingPostgres} from "@/lib/databaseMode";
import {primaryPool,pinned} from "@/lib/postgresPrimary";
import {agentQueue} from "@/lib/agents/queue";
import {hosted} from "@/lib/hosted";
import {runHostedJobs} from "@/lib/agents/hostedRun";
import {repositoryForProject} from "@/lib/projectRepository";

export const dynamic="force-dynamic";
export const maxDuration=300;
const error=(status:number)=>Response.json({error:"Queue action unavailable"},{status});
function queue(){
  const pool=primaryPool();
  return agentQueue(pool,pinned(pool));
}

export async function GET(){
  const {projectId}=await getSession({ sample: true });
  if(!projectId) return error(403);
  if(!usingPostgres()) return Response.json({enabled:false});
  try{
    const state=await queue().monitor(projectId);
    // Jobs run inside requests on a hosted site. Pick up any that were left waiting.
    if(hosted() && Number(state.queued)>0 && !Number(state.running)) runHostedJobs();
    return Response.json({enabled:true,...state,...(hosted()?{online:1}:{})},{headers:{"Cache-Control":"private, no-store"}});
  }catch{return error(503);}
}

export async function POST(req:Request){
  const session=await getSession(),{projectId}=session;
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
    await spendAi(session,REVIEW_COST);
    const runId=await queue().retry(projectId,data.runId,repo??null);
    if(runId) runHostedJobs();
    return runId?Response.json({runId}):error(409);
  }catch(e){return e instanceof AiLimitError?Response.json({error:e.message},{status:429}):error(503);}
}
