import {getProjectAgent} from "@/lib/agents/projectAccess";
import {postRun} from "@/lib/agents/postRun";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=60;

/** Send a finished run's comment to GitHub or Jira. */
export async function POST(_req:Request,{params}:{params:Promise<{id:string;runId:string}>}){
  const {id,runId}=await params;
  const agent=await getProjectAgent(id),run=Number(runId);
  if(!agent || !Number.isSafeInteger(run) || run<1) return Response.json({error:"Not found"},{status:404});
  try{
    const result=await postRun(agent.project_id!,agent.id,run);
    return Response.json(result,{status:"error" in result?409:200});
  }catch{
    return Response.json({error:"Could not post. Check the connection in Settings, then try again."},{status:502});
  }
}
