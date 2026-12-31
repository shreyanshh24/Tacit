import {requireProjectId} from "../lib/projectScope";
import {retrievalIssues,type EvalCase} from "./evalCorpus";

type Hit={id:number;source_id:string|null;content:string};

export function assess(example:EvalCase,expected:number[],hits:Hit[]){
  const ids=new Set(hits.map(h=>h.id));
  if(ids.size!==hits.length) throw Error("Duplicate results");
  if(!expected.length) throw Error("Empty reference ranking");
  const recall=expected.filter(id=>ids.has(id)).length/expected.length;
  const complete=!retrievalIssues(example,hits.map(h=>({sourceId:h.source_id??"",content:h.content}))).length;
  return {recall,complete};
}

export function vectorQuery(mode:"exact"|"hnsw",project:number,query:number[]){
  requireProjectId(project);
  if(query.length!==384 || !query.every(Number.isFinite) || !query.some(v=>v!==0))
    throw Error("Invalid MiniLM query");
  // Adding zero prevents the approximate index from satisfying the exact sort.
  // Keep the raw distance expression on the indexed path for the HNSW planner.
  const order=mode==="exact"?"(embedding <=> $2::vector) + 0, id":"embedding <=> $2::vector";
  const text=`WITH nearest AS MATERIALIZED (
    SELECT id, embedding <=> $2::vector AS distance FROM tacit_full.vector_docs
    WHERE project_id=$1 AND quarantined_at IS NULL AND superseded_at IS NULL
      AND source_deleted_at IS NULL AND embedding IS NOT NULL
    ORDER BY ${order} LIMIT 8
  )
  SELECT d.id,d.source,d.source_id,d.author,d.ts,d.title,d.content,d.linked_jira_key,d.linked_jira_url,
    1-n.distance AS score
  FROM nearest n JOIN tacit_full.vector_docs d ON d.id=n.id
  WHERE d.project_id=$1 ORDER BY n.distance,d.id`;
  return {text,values:[project,JSON.stringify(query)]};
}
