import type {DocumentRow,DecisionRow} from "./db";
import {sql,type Steps} from "./sqlDriver";
import {parseJson} from "./sourceAudit";
import {requireProjectId,type ProjectId} from "./projectScope";

type Document=Pick<DocumentRow,"id"|"source"|"source_id"|"ts"|"content">;
type Extracted=Pick<DecisionRow,"title"|"reasoning"|"outcome"|"alternatives"|"people"> & {decision:string};
const normalize=(value:string)=>value.normalize("NFKC").trim().replace(/\s+/g," ").toLowerCase();

export function processedQuery(project:ProjectId,key:string,hash:string){
  return sql("SELECT 1 FROM @.decision_extraction_sources WHERE project_id=? AND source_key=? AND content_hash=?",
    requireProjectId(project),key,hash);
}

export function* extractSteps(pg:boolean,project:ProjectId,doc:Document,ref:string,key:string,hash:string,
  result:Extracted|null):Steps<"skipped"|"decisions">{
  // Recheck eligibility after inference. Keep the receipt, row and index atomic.
  const [owner]=yield sql("SELECT id FROM @.projects WHERE id=?"+(pg?" FOR UPDATE":""),requireProjectId(project));
  if(!owner || (yield processedQuery(project,key,hash)).length) return "skipped";
  const [source]=yield sql(`SELECT source_id FROM @.documents WHERE project_id=? AND id=? AND source=? AND content=?
    AND quarantined_at IS NULL AND superseded_at IS NULL AND source_deleted_at IS NULL`+(pg?" FOR UPDATE":""),
    project,doc.id,doc.source,doc.content);
  if(!source || source.source_id!==doc.source_id || ref!==(doc.source_id?.trim()?doc.source_id:String(doc.id))) return "skipped";
  let added=false;
  if(result){
    const refs=pg
      ? "SELECT value FROM json_array_elements_text(CASE WHEN source_ids IS JSON ARRAY THEN source_ids::json ELSE '[]'::json END)"
      : "SELECT value FROM json_each(CASE WHEN json_valid(source_ids) THEN source_ids ELSE '[]' END) WHERE type='text'";
    const existing=yield sql(`SELECT decision,source_ids,source_document_id FROM @.decisions
      WHERE project_id=? AND decision IS NOT NULL AND (source_document_id=? OR ? IN (${refs}))`,project,doc.id,ref);
    const duplicate=existing.some(row=>{
      const refs=parseJson(row.source_ids as string|null);
      return (row.source_document_id===doc.id || (Array.isArray(refs)&&refs.includes(ref))) &&
        normalize(String(row.decision))===normalize(result.decision);
    });
    if(!duplicate){
      const [saved]=yield sql(`INSERT INTO @.decisions(title,decision,reasoning,alternatives,people,outcome,ts,source_ids,project_id,source_document_id)
        VALUES(?,?,?,?,?,?,?,?,?,?) RETURNING id`,result.title,result.decision,result.reasoning,result.alternatives,result.people,
        result.outcome,doc.ts,JSON.stringify([ref]),project,doc.id);
      // SQLite maintains these links with triggers. The staging schema has none.
      if(pg && /^[A-Z][A-Z0-9_]*-[1-9][0-9]*$/.test(ref.toUpperCase()))
        yield sql("INSERT INTO @.decision_ticket_links(project_id,ticket,decision_id) VALUES(?,?,?)",project,ref.toUpperCase(),saved.id);
      added=true;
    }
  }
  yield sql("INSERT INTO @.decision_extraction_sources(project_id,source_key,content_hash) VALUES(?,?,?)",project,key,hash);
  return added?"decisions":"skipped";
}
