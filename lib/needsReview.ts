import {memberLock} from "./decisionVersions";
import {answerReferences,candidateReason,decisionReferences,parseJson,referenceFlag,type SavedReference,type HistoryFlag} from "./sourceAudit";
import {sql} from "./sqlDriver";
import {OWN_CHAT} from "./projectAccess";
import {one,rows,type Execute} from "./operationDriver";
import {saveSourceReview,sourceReviewVersion,state as readState,undo,type ReviewRecord} from "./sourceReviewAcknowledgments";
import {chatSources} from "./chatSources";

export interface NeedsReviewItem {
  id: number;
  type: ReviewRecord;
  title: string;
  href: string;
  flagCount: number;
}

export interface ReviewedItem extends NeedsReviewItem {
  reviewedAt: string;
  reviewedBy: string | null;
  undoToken?: string;
}

export interface ProjectReviewLists {
  items: NeedsReviewItem[];
  reviewedItems: ReviewedItem[];
}

type ReviewCandidate = {
  status?:string; saved_at:string|null;
  id: number;
  type: ReviewRecord;
  title: string | null;
  conversation_id: number | null;
  meta: string | null;
  sources: string | null;
  source_document_id: number | null;
};


type Match={id:number;sourceId:string|null;candidate:number|boolean;quarantinedAt:string|null};

function* inspect(project:number,refs:SavedReference[],pg:boolean){
  const flags=new Map<string,HistoryFlag>();
  const base=`SELECT d.id,d.source_id AS "sourceId",(${candidateReason(true,pg)}) IS NOT NULL AS candidate,
    d.quarantined_at AS "quarantinedAt" FROM @.documents d WHERE project_id=?`;
  for(const ref of refs){
    const path=ref.sourceId;
    const filter=(ref.source!==null?" AND source=?":"")+(ref.content!==null?" AND content=?":"");
    const args=[ref.source,ref.content].filter(v=>v!==null);
    let matches:Match[]=[];
    if(ref.documentId!==null){
      matches=yield* rows<Match>(sql(base+` AND id=? AND (CAST(? AS text) IS NULL OR source_id=? OR
        (NULLIF(trim(source_id),'') IS NULL AND CAST(id AS text)=?))`+filter,project,ref.documentId,path,path,path,...args));
    }
    if(!matches.length && path!==null){
      matches=yield* rows<Match>(sql(base+" AND source_id=?"+filter+(ref.content===null?" AND superseded_at IS NULL":"")+" ORDER BY id",project,path,...args));
    }
    const flag=referenceFlag(ref,matches);
    if(flag) flags.set(JSON.stringify(flag),flag);
  }
  return [...flags.values()];
}

export function reviews<A extends boolean>(run:Execute<A>,pg:boolean){
  return {
    list:(project:number,member?:number)=>run(list(project,member,pg),true),
    decision:(project:number,id:number,paths:unknown,doc:number|null)=>run((function*(){
      const flags=yield* inspect(project,decisionReferences(paths,doc),pg);
      return {sourceReview:flags,sourceReviewState:yield* readState(project,"decision",id,flags)};
    })()),
    answer:(project:number,id:number,meta:string|null,sources:string|null)=>run((function*(){
      const flags=yield* inspect(project,answerReferences(meta,sources),pg);
      return {...yield* chatSources(project,meta,sources),sourceReview:flags,sourceReviewState:yield* readState(project,"answer",id,flags)};
    })()),
    undo:(project:number,type:ReviewRecord,id:number,member:number,token:string)=>run(undo(project,type,id,member,token,pg),true),
    mark:(project:number,type:ReviewRecord,id:number,member:number,version:string)=>run((function*(){
      if(!(yield memberLock(project,member,pg)).length) return {status:403,error:"Invalid project membership."} as const;
      const row=type==="decision"
        ?yield* one<ReviewCandidate>(sql("SELECT source_ids AS sources,source_document_id FROM @.decisions WHERE id=? AND project_id=?",id,project))
        :yield* one<ReviewCandidate>(sql(`SELECT x.meta,x.sources,x.status FROM @.chat_messages x JOIN @.chat_conversations c ON c.id=x.conversation_id
          JOIN @.members m ON m.id=? WHERE x.id=? AND x.role='assistant' AND c.project_id=? AND ${OWN_CHAT}`,member,id,project));
      if(!row) return {status:404,error:"Saved record not found."} as const;
      if(row.status==="streaming") return {status:409,error:"Wait for the answer to finish."} as const;
      const flags=yield* inspect(project,type==="decision"?decisionReferences(parseJson(row.sources),row.source_document_id):answerReferences(row.meta,row.sources),pg);
      if(sourceReviewVersion(flags)!==version) return {status:409,error:"The source flags have changed. Reload the record before reviewing it."} as const;
      yield* saveSourceReview(project,type,id,version,member);
      return {status:200,sourceReviewState:yield* readState(project,type,id,flags)} as const;
    })(),true),
  };
}

function* list(project:number,member:number|undefined,pg:boolean){
    const candidates=yield* rows<ReviewCandidate>(sql(`
      SELECT id,'decision' AS type,title,NULL AS conversation_id,NULL AS meta,source_ids AS sources,
        source_document_id,ts AS saved_at FROM @.decisions WHERE project_id=? AND source_ids IS NOT NULL
      UNION ALL SELECT x.id,'answer',c.title,c.id,x.meta,x.sources,NULL,x.created_at
        FROM @.chat_messages x JOIN @.chat_conversations c ON c.id=x.conversation_id JOIN @.members m ON m.id=?
        WHERE c.project_id=? AND x.role='assistant' AND x.status IS DISTINCT FROM 'streaming'
        AND (x.meta IS NOT NULL OR x.sources IS NOT NULL) AND ${OWN_CHAT}`,project,member??null,project));
    const time=(s:string|null)=>s?Date.parse(s)||0:0;
    candidates.sort((a,b)=>time(b.saved_at)-time(a.saved_at)||a.type.localeCompare(b.type)||b.id-a.id);
    const items: NeedsReviewItem[] = [];
    const reviewedItems: ReviewedItem[] = [];
    for (const { id, type, title, conversation_id:conversationId, meta, sources, source_document_id:sourceDocumentId } of candidates) {
      const flags=yield* inspect(project,type==="decision"?decisionReferences(parseJson(sources),sourceDocumentId):answerReferences(meta,sources),pg);
      const state=yield* readState(project,type,id,flags,member);
      if (!state) continue;
      const item: NeedsReviewItem = {
        id,
        type,
        title: title?.trim() || (type === "decision" ? "Untitled decision" : "Untitled conversation"),
        href: type === "decision" ? `/decisions?decision=${id}` : `/?conversation=${conversationId}&answer=${id}`,
        flagCount: flags.length,
      };
      if (state.reviewedAt) {
        reviewedItems.push({
          ...item, reviewedAt: state.reviewedAt, reviewedBy: state.reviewedBy, undoToken: state.undoToken,
        });
      } else {
        items.push(item);
      }
    }
    reviewedItems.sort((a, b) => b.reviewedAt.localeCompare(a.reviewedAt));
    return { items, reviewedItems };
}
