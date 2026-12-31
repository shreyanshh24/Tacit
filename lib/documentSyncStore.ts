import {one,rows,timestamp,type Execute} from "./operationDriver";
import {sql} from "./sqlDriver";
import {requireProjectId} from "./projectScope";

export interface Candidate {
  source: "drive" | "transcript" | "docs";
  source_id: string;
  title: string;
  content: string;
  ts: string;
}

export interface SyncedDocument {
  id: number;
  source: Candidate["source"];
  source_id: string;
  source_deleted_at: string | null;
}

export function documentSync<A extends boolean>(run:Execute<A>,pg:boolean){
  function* check(project:number,lock=false){
    requireProjectId(project);
    if(!(yield* one(sql("SELECT id FROM @.projects WHERE id=?"+(pg&&lock?" FOR UPDATE":""),project)))) throw Error("Project not found.");
  }
  const cited="EXISTS (SELECT 1 FROM @.decisions WHERE project_id=d.project_id AND source_document_id=d.id)";
  const active="d.project_id=? AND d.source=? AND d.source_id=? AND d.quarantined_at IS NULL AND d.superseded_at IS NULL";
  return {
    snapshot:(project:number)=>run((function*(){
      yield* check(project);
      return yield* rows<SyncedDocument>(sql(`SELECT id,source,source_id,source_deleted_at FROM @.documents WHERE project_id=?
        AND source_id IS NOT NULL AND (sync_origin='project_sync' OR superseded_at IS NOT NULL) ORDER BY id`,project));
    })()),
    publish:(project:number,previous:SyncedDocument[],prepared:(Candidate & {embedding:Buffer})[],
      presence:(doc:SyncedDocument)=>"present"|"missing"|"unknown")=>run((function*(){
      yield* check(project,true);
      const now=timestamp();
      for(const doc of previous){
        const state=presence(doc);
        if(state==="missing" && !doc.source_deleted_at){
          yield sql(`UPDATE @.documents AS d SET superseded_at=coalesce(d.superseded_at,?),source_deleted_at=?
            WHERE d.project_id=? AND d.id=? AND d.source_deleted_at IS NULL AND
            (d.superseded_at IS NOT NULL OR d.quarantined_at IS NOT NULL OR ${cited})`,now,new Date().toISOString(),project,doc.id);
          yield sql("DELETE FROM @.documents WHERE project_id=? AND id=? AND superseded_at IS NULL",project,doc.id);
        }else if(state==="present" && doc.source_deleted_at){
          yield sql("UPDATE @.documents SET source_deleted_at=NULL WHERE project_id=? AND id=?",project,doc.id);
        }
      }
      for(const doc of prepared){
        const key=[project,doc.source,doc.source_id];
        const keep=yield* one<{id:number}>(sql(`SELECT d.id FROM @.documents d WHERE ${active}
          AND d.sync_origin='project_sync' AND d.content=? AND d.title=? ORDER BY ${cited} DESC,d.id DESC LIMIT 1`, ...key,doc.content,doc.title));
        const replaced=`${active} AND d.id IS DISTINCT FROM ? AND (d.source<>'transcript' OR d.sync_origin='project_sync' OR d.content=?)`;
        const args=[...key,keep?.id??null,doc.content];
        yield sql(`UPDATE @.documents AS d SET superseded_at=? WHERE ${replaced} AND ${cited}`,now,...args);
        yield sql(`DELETE FROM @.documents AS d WHERE ${replaced}`,...args);
        if(!keep) yield sql(`INSERT INTO @.documents(project_id,source,source_id,ts,title,content,${pg?"embedding_blob":"embedding"},sync_origin)
          VALUES(?,?,?,?,?,?,?,'project_sync')`,...key,doc.ts,doc.title,doc.content,doc.embedding);
      }
    })(),true),
  };
}
