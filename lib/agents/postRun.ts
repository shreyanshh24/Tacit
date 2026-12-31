import {inProject} from "../githubAccount";
import {prComment,qualityPR} from "../github";
import {jiraComment} from "../jira";
import {repositoryForProject} from "../projectRepository";
import {openToken} from "../secretBox";
import {operationsDb} from "../workspaceDb";

/** What a run prepared but did not send. Only the server writes this. */
export type Pending={kind:"github";pr:number;comment:string;head?:string}
  |{kind:"jira";items:{key:string;comment:string}[]};

/** Old agents have no setting and keep posting. New ones wait unless told otherwise. */
export const postsAlone=(config:{post?:unknown})=>config.post!==false;

/** Post a finished run after someone read it. Two clicks can never post twice. */
export async function postRun(project:number,agent:number,run:number){
  const db=operationsDb();
  const saved=await db.run(project,agent,run);
  const pending=(saved?.result?JSON.parse(saved.result):null)?.pending as Pending|undefined;
  if(!saved || saved.status!=="done" || !pending || saved.jira_ref || saved.pr_ref) return {error:"There is nothing left to post."};
  if(pending.kind==="github"){
    const repo=await repositoryForProject(project);
    if(!repo || saved.github_repo!==repo) return {error:"The project's repository changed. Run the agent again."};
    return inProject(project,repo,async()=>{
      if(pending.head && (await qualityPR(pending.pr,repo)).head.sha!==pending.head)
        return {error:"The pull request changed after this review. Run the agent again."};
      if(!await db.claimPost(project,agent,run,"pr_ref",String(pending.pr))) return {error:"This was already posted."};
      try{await prComment(pending.pr,pending.comment,repo);}
      catch(error){await db.releasePost(project,agent,run);throw error;}
      return {posted:"#"+pending.pr};
    });
  }
  const connection=await db.jira(project);
  const jira={baseUrl:connection?.jira_base_url,email:connection?.jira_email,token:openToken(project,connection?.jira_token)};
  const keys=pending.items.map(i=>i.key).join(", ");
  if(!await db.claimPost(project,agent,run,"jira_ref",keys)) return {error:"This was already posted."};
  const done:string[]=[];
  try{
    for(const item of pending.items){await jiraComment(item.key,item.comment,jira);done.push(item.key);}
  }catch(error){
    // Keep a record of anything already sent, so a retry cannot repeat it.
    if(!done.length){await db.releasePost(project,agent,run);throw error;}
    return {error:"Posted to "+done.join(", ")+", then Jira stopped. Post the rest by hand."};
  }
  return {posted:keys};
}
