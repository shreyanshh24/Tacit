import type {Database} from "better-sqlite3";
import {candidateReason,decisionReferences,looksLikeLegacyPath,parseJson} from "./sourceAudit";
import {id} from "./database";
import {requireProjectId} from "./projectScope";
import {sql,sqliteDriver,type Steps,type Row} from "./sqlDriver";

export type Change = {id:number;reason:string} & (
  {replacementId:number} | {text:string;title?:string}
);
type Revision = {status:number;error?:string;decisionId?:number;version?:number};

// Lock one project before checking the tip. SQLite already holds its immediate write lock.
export function memberLock(project:number,member:number,pg:boolean){
  return sql(`SELECT p.id FROM @.projects p JOIN @.members m ON m.team_id=p.team_id
    WHERE p.id=? AND m.id=?`+(pg?" FOR UPDATE OF p":""),requireProjectId(project),id(member));
}

export function* eligible(project:number,row:Row,pg:boolean):Steps<boolean>{
  if(typeof row.decision!=="string" || !row.decision.trim()) return false;
  const doc=row.source_document_id;
  if(doc!=null && !(yield sql("SELECT 1 FROM @.documents WHERE project_id=? AND id=? AND quarantined_at IS NULL",project,doc)).length)
    return false;
  const refs=decisionReferences(parseJson(row.source_ids as string|null),doc);
  const reason=candidateReason(true,pg);
  const base=`SELECT (${reason}) IS NOT NULL AS flagged FROM @.documents d WHERE project_id=?`;
  for(const ref of refs){
    let matches:Row[]=[];
    if(ref.documentId!==null){
      matches=yield sql(base+" AND id=? AND (CAST(? AS text) IS NULL OR source_id=? OR (NULLIF(trim(source_id),'') IS NULL AND CAST(id AS text)=?))",
        project,ref.documentId,ref.sourceId,ref.sourceId,ref.sourceId);
    }
    if(!matches.length) matches=yield sql(base+" AND source_id=? AND superseded_at IS NULL",project,ref.sourceId);
    if(matches.some(m=>m.flagged) || (!matches.length && looksLikeLegacyPath(ref))) return false;
  }
  return true;
}

export function* revisionSteps(project:number,member:number,change:Change,pg:boolean):Steps<Revision>{
  if(!(yield memberLock(project,member,pg)).length) return {status:403,error:"Invalid project membership."};
  const read=(key:number)=>sql(`SELECT d.*,v.version,s.decision_id AS successor FROM @.decisions d
    LEFT JOIN @.decision_versions v ON v.project_id=d.project_id AND v.decision_id=d.id
    LEFT JOIN @.decision_versions s ON s.project_id=d.project_id AND s.previous_id=d.id
    WHERE d.project_id=? AND d.id=?`,project,key);
  const [previous]=yield read(change.id);
  const replacement="replacementId" in change?(yield read(change.replacementId))[0]:undefined;
  if(!previous || ("replacementId" in change && !replacement))
    return {status:404,error:"Decision not found in this project."};
  if(previous.successor || (replacement && (replacement.successor || replacement.version || replacement.id===previous.id)))
    return {status:409,error:"This version has already changed. Refresh and select an independent decision."};
  for(const row of [previous,replacement]){
    if(row && !(yield* eligible(project,row,pg)))
      return {status:409,error:"A decision is empty or has an unavailable or flagged source."};
  }
  const version=Number(previous.version??1)+1;
  const now=new Date().toISOString().slice(0,19).replace("T"," ");
  // A human edit inherits ticket scope through the edge, never the old citation.
  const decisionId="text" in change?id((yield sql(`INSERT INTO @.decisions(project_id,title,decision,outcome,source_ids,ts)
    VALUES(?,?,?,'active','[]',?) RETURNING id`,project,change.title||previous.title,change.text,now))[0].id):change.replacementId;
  yield sql(`INSERT INTO @.decision_versions(project_id,previous_id,decision_id,version,changed_by,reason,changed_at)
    VALUES(?,?,?,?,?,?,?)`,project,previous.id,decisionId,version,member,change.reason,now);
  return {status:201,decisionId,version};
}

export function supersedeDecision(db:Database,project:number,member:number,change:Change){
  return sqliteDriver(db).runSync(revisionSteps(project,member,change,false));
}
