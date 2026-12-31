import {Client} from "pg";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {evaluationDocs,distractors,labeledCases}=require("../scripts/evalCorpus.ts");
const {encodeEmbedding,embed}=require("../lib/embeddings.ts");
const {postgresMemory}=require("../lib/memoryStore.ts");
const {latencyStats}=require("../scripts/scrumBenchmark.ts");

export async function seedVectorChat(config){
  const db=new Client({host:"127.0.0.1",port:Number(config.TACIT_REHEARSAL_PORT),
    database:"tacit_rehearsal",user:"tacit_app",password:config.TACIT_REHEARSAL_PASSWORD});
  try{
    await db.connect();
    const q=(text,args)=>db.query(text,args);
    const docs=evaluationDocs(),noise=distractors(32);
    const total=10000+docs.filter(d=>d.excluded).length;
    for(const [i,d] of [...docs,...noise].entries()){
      await q(`INSERT INTO tacit_full.documents(id,project_id,source,source_id,content,embedding_blob,quarantined_at,superseded_at)
        SELECT n,$1,'upload',coalesce($2::text,'DISTRACTOR_'||n),$3,$4,$5,$6
        FROM generate_series($7::int,$8::int,$9::int) n`,[d.excluded==="foreign"?2:1,i<docs.length?d.sourceId:null,
        d.content,encodeEmbedding(await embed(d.content)),d.excluded==="quarantine"?"x":null,
        d.excluded==="superseded"?"x":null,i+1,i<docs.length?i+1:total,noise.length]);
    }
    const source=key=>docs.findIndex(d=>!d.excluded&&d.sourceId===key)+1;
    await q(`INSERT INTO tacit_full.decisions(id,project_id,title,decision,source_document_id,source_ids)
      VALUES(1,1,'Migration','Wait for multiple organizations in production',$1,'[]'),
      (2,1,'Migration','Move to PostgreSQL with pgvector before private beta for concurrent writes',$2,'[]')`,
      [source("UPLOAD-ORIG"),source("UPLOAD-REV")]);
    await q("INSERT INTO tacit_full.decision_versions(project_id,previous_id,decision_id,version,changed_by,reason,changed_at) VALUES (1,1,2,2,1,'Concurrent writes','2026-01-01')");
    assert.equal(Number((await q("SELECT count(*) FROM tacit_full.document_vectors WHERE project_id=1")).rows[0].count),10000);
    await q("ANALYZE tacit_full.documents; ANALYZE tacit_full.document_vectors");
    const times={node:[],exact:[]};
    for(const [i,c] of labeledCases().entries()){
      const v=await embed(c.question);
      let expected;
      for(const mode of i%2?["node","exact"]:["exact","node"]){
        const store=postgresMemory(db,undefined,mode);
        const start=performance.now();
        const hits=await store.search(1,v,8);
        times[mode].push(performance.now()-start);
        const ids=hits.map(h=>h.id);
        if(expected) assert.deepEqual(ids,expected);
        expected=ids;
      }
    }
    console.log("Search only (ms)",latencyStats(times.node),latencyStats(times.exact));
  }finally{await db.end();}
}
