import type Database from "better-sqlite3";
import type {DocumentRow} from "./db";
import {id,type PgExecutor} from "./database";
import {sqliteDriver,postgresDriver,sql,type Steps,type Transaction} from "./sqlDriver";
import {activeDocuments,requireProjectId,type ProjectId,type DocumentLookup} from "./projectScope";
import {rankVectors,vectorSql} from "./vectorStore.mjs";

export type SourceRow = Pick<DocumentRow,"id"|"source"|"source_id"|"title"|"author"|"ts"|"content"|"linked_jira_key"|"linked_jira_url"> &
  {quarantined_at:string|null;superseded_at:string|null;source_deleted_at:string|null};
type Ranked = {id:number;score:number};
type Note = {title:string; content:string; ts:string; embedding:Buffer; key:string|null; url:string|null};
type Capture = Pick<DocumentRow,"id"|"source_id"|"title"|"content"|"ts"|"author"|"linked_jira_key"|"linked_jira_url"> & {member_name:string|null};
type Seed = Pick<DocumentRow,"source"|"source_id"|"title"|"content"|"ts"|"author"> & {embedding:Buffer};
const active="project_id=? AND quarantined_at IS NULL AND superseded_at IS NULL AND source_deleted_at IS NULL";

function combine(rows:DocumentRow[],top:Ranked[]){
  const byId=new Map(rows.map(row=>[row.id,row]));
  return top.flatMap(({id,score})=>{
    const row=byId.get(id);
    return row?[{...row,score}]:[];
  });
}

export function sqliteMemory(db:Database.Database){
  const lookup=(project:ProjectId,filter:DocumentLookup)=>activeDocuments(db,requireProjectId(project),filter);
  function hydrate(project:ProjectId,top:Ranked[]){
    return top.length?combine(lookup(project,{ids:top.map(t=>t.id)}),top):[];
  }
  function vectors(project:ProjectId){
    return db.prepare(vectorSql).all(requireProjectId(project)) as {id:number;embedding:unknown}[];
  }
  function searchSync(project:ProjectId,vector:number[],limit:number){
    return hydrate(project,rankVectors(vectors(project),vector,limit));
  }
  return {
    ...common(sqliteDriver(db),false),
    lookup:async(project:ProjectId,filter:DocumentLookup)=>lookup(project,filter),
    search:async(project:ProjectId,vector:number[],limit:number)=>searchSync(project,vector,limit),
    searchSync,hydrate,
  };
}

export function usableVector(vector:number[]){
  return vector.length===384 && Array.from(vector).every(x=>Number.isFinite(x) && Math.abs(x)<=1e10)
    && vector.some(x=>Math.abs(x)>=1e-10);
}

export function postgresMemory(pg:PgExecutor,transaction?:Transaction,ranking:"node"|"exact"="node"){
  const driver=postgresDriver(pg,transaction);
  async function lookup(project:ProjectId,filter:DocumentLookup){
    const base=`SELECT id,source,source_id,author,ts,title,content,linked_jira_key,linked_jira_url
      FROM @.documents WHERE ${active}`;
    requireProjectId(project);
    const statement="exact" in filter
      ?sql(base+" AND source_id=? ORDER BY id LIMIT 1",project,filter.exact)
      :"mention" in filter
      ?sql(base+" AND source_id<>? AND content ILIKE ? ORDER BY id LIMIT 3",project,filter.mention,"%"+filter.mention+"%")
      :sql(base+" AND id=ANY(?::bigint[]) ORDER BY id",project,filter.ids);
    return await driver.query(statement) as unknown as DocumentRow[];
  }
  return {
    ...common(driver,true),lookup,
    async search(project:ProjectId,vector:number[],limit:number){
      requireProjectId(project);
      if(!Number.isSafeInteger(limit)||limit<=0) return [];
      if(ranking==="exact" && usableVector(vector)){
        // A missing vector sorts first even for LIMIT 1. Never return a partial
        // ranking. Adding zero prevents an approximate index satisfying the sort.
        const {rows:hits}=await pg.query(`WITH nearest AS MATERIALIZED (
          SELECT d.id,v.embedding <=> $2::vector AS distance
          FROM (SELECT id FROM tacit_full.documents WHERE ${active.replace("?","$1")}
            AND (embedding_blob IS NOT NULL OR embedding_text IS NOT NULL)) d
          LEFT JOIN tacit_full.document_vectors v ON v.document_id=d.id AND v.project_id=$1
          ORDER BY (v.embedding <=> $2::vector)+0 NULLS FIRST,d.id LIMIT $3
        )
        SELECT d.id,d.source,d.source_id,d.author,d.ts,d.title,d.content,d.linked_jira_key,d.linked_jira_url,
          1-n.distance AS score FROM nearest n JOIN tacit_full.documents d ON d.id=n.id
        WHERE d.project_id=$1 ORDER BY n.distance,d.id`,[project,JSON.stringify(vector),limit]);
        if(hits.every(hit=>Number.isFinite(hit.score))) return hits.map(hit=>({...hit,id:id(hit.id)})) as unknown as (DocumentRow & Ranked)[];
      }
      const rows=await driver.query(sql(`SELECT id,embedding_blob,embedding_text FROM @.documents WHERE ${active}
        AND (embedding_blob IS NOT NULL OR embedding_text IS NOT NULL) ORDER BY id`,requireProjectId(project)));
      const top=rankVectors(rows.map(r=>({id:id(r.id),embedding:r.embedding_blob??r.embedding_text})),vector,limit);
      return top.length?combine(await lookup(project,{ids:top.map(t=>t.id)}),top):[];
    },
  };
}

function common({query,run}:Pick<ReturnType<typeof sqliteDriver>,'query'|'run'>,pg:boolean){
  const column=pg?"embedding_blob":"embedding";
  return {
    // An exact ID may reference an archived copy. Legacy paths may only
    // resolve a single current version. Callers must handle quarantine.
    async versions(project:ProjectId,ref:{id:number}|{path:string}){
      const base=`SELECT id,source,source_id,title,author,ts,content,linked_jira_key,linked_jira_url,
        quarantined_at,superseded_at,source_deleted_at FROM @.documents WHERE project_id=?`;
      requireProjectId(project);
      return await query("id" in ref?sql(base+" AND id=?",project,ref.id)
        :sql(base+" AND source_id=? AND superseded_at IS NULL ORDER BY id LIMIT 2",project,ref.path)) as unknown as SourceRow[];
    },
    async captures(project:ProjectId){
      return await query(sql(`SELECT d.id,d.source_id,d.title,d.content,d.ts,d.author,d.linked_jira_key,d.linked_jira_url,
        m.name member_name FROM @.documents d JOIN @.projects p ON p.id=d.project_id
        LEFT JOIN @.members m ON m.id=d.member_id AND m.team_id=p.team_id
        WHERE d.source='upload' AND d.project_id=? AND d.quarantined_at IS NULL
        AND d.superseded_at IS NULL AND d.source_deleted_at IS NULL ORDER BY d.id DESC`,requireProjectId(project))) as unknown as Capture[];
    },
    async jiraBase(project:ProjectId){
      return (await query(sql("SELECT jira_base_url FROM @.projects WHERE id=?",requireProjectId(project))))[0]?.jira_base_url as string|null;
    },
    async extraction(project:ProjectId){
      return await query(sql(`SELECT id,source,source_id,ts,content FROM @.documents WHERE ${active} ORDER BY id`,requireProjectId(project))) as unknown as Pick<DocumentRow,"id"|"source"|"source_id"|"ts"|"content">[];
    },
    capture(project:ProjectId,member:number,note:Note){
      return run((function*():Steps<string>{
        // Serialize allocation per project. Never renumber a surviving reference.
        const [account]=yield sql(`SELECT m.name FROM @.projects p JOIN @.members m ON p.team_id=m.team_id
          WHERE p.id=? AND m.id=?`+(pg?" FOR UPDATE OF p":""),requireProjectId(project),id(member));
        if(!account) throw Error("Invalid project membership");
        const refs=yield sql("SELECT source_id FROM @.documents WHERE project_id=? AND source_id LIKE 'UPLOAD-%'",project);
        let max=0;
        for(const row of refs){
          const match=/^UPLOAD-(\d+)$/i.exec(String(row.source_id));
          if(match) max=Math.max(max,id(match[1]));
        }
        const ref="UPLOAD-"+id(max+1);
        yield sql(`INSERT INTO @.documents(source,source_id,author,ts,title,content,${column},project_id,member_id,linked_jira_key,linked_jira_url)
          VALUES('upload',?,?,?,?,?,?,?,?,?,?)`,ref,account.name,note.ts,note.title,note.content,note.embedding,project,member,note.key,note.url);
        return ref;
      })());
    },
    seed(project:ProjectId,docs:Seed[]){
      return run((function*():Steps<number>{
        const [found]=yield sql("SELECT id FROM @.projects WHERE id=?"+(pg?" FOR UPDATE":""),requireProjectId(project));
        if(!found) throw Error("Project not found");
        let count=0;
        for(const doc of docs){
          const rows=yield sql(`INSERT INTO @.documents(project_id,source,source_id,author,ts,title,content,${column})
            SELECT ?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM @.documents WHERE project_id=? AND source_id=?) RETURNING id`,
            project,doc.source,doc.source_id,doc.author,doc.ts,doc.title,doc.content,doc.embedding,project,doc.source_id);
          count+=rows.length;
        }
        return count;
      })());
    },
  };
}
