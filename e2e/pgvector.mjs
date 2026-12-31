import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {Client} from "pg";
import {pipeline,env} from "@xenova/transformers";
import {startPostgres} from "./postgres.mjs";

const require=createRequire(import.meta.url);
const {labeledCases,evaluationDocs,distractors}=require("../scripts/evalCorpus.ts");
const {assess,vectorQuery}=require("../scripts/pgvectorBenchmark.ts");
const {latencyStats}=require("../scripts/scrumBenchmark.ts");
const {postgresMemory}=require("../lib/memoryStore.ts");
const {encodeEmbedding}=require("../lib/embeddings.ts");
const cases=labeledCases();
const sensitivity=process.argv.includes("--sensitivity");
const sizes=sensitivity?[10000]:[100,1000,10000];
const modes=["node","exact","hnsw40","hnsw200",...(sensitivity?["hnsw1000"]:[])];
const round=n=>Number(n.toFixed(3));

// One model and identical Float32 values for every method. No network inference.
env.allowRemoteModels=false;
const model=await pipeline("feature-extraction","Xenova/all-MiniLM-L6-v2");
async function vectors(texts){
  const result=[];
  for(let i=0;i<texts.length;i+=32){
    const batch=await model(texts.slice(i,i+32),{pooling:"mean",normalize:true});
    result.push(...batch.tolist());
  }
  return result;
}
const queries=await vectors(cases.map(c=>c.question));
const docs=evaluationDocs();
const active=docs.filter(d=>!d.excluded).length;
// Unique references avoid thousands of identical cosine scores at the cutoff.
const noise=distractors(11000).map((d,i)=>({...d,content:d.content+" Work item "+(10000+i)+"."}));
const embedded=await vectors([...docs,...noise].map(d=>d.content));
const instance=await startPostgres(null,async admin=>{
  await admin.query("CREATE EXTENSION vector; CREATE SCHEMA tacit_full");
},{vector:true});
const client=new Client({host:"127.0.0.1",port:Number(instance.config.TACIT_REHEARSAL_PORT),
  database:"tacit_rehearsal",user:"tacit_app",password:instance.config.TACIT_REHEARSAL_PASSWORD});
const query=(sql,args)=>client.query(sql,args);

async function seed(size){
  await query(`DROP TABLE IF EXISTS tacit_full.documents,tacit_full.vector_docs;
    CREATE TABLE tacit_full.documents (
      id bigint PRIMARY KEY,project_id bigint,source text,source_id text,author text,ts text,title text,
      content text,linked_jira_key text,linked_jira_url text,quarantined_at text,superseded_at text,
      source_deleted_at text,embedding_blob bytea,embedding_text text);
    CREATE TABLE tacit_full.vector_docs (LIKE tacit_full.documents INCLUDING ALL);
    ALTER TABLE tacit_full.vector_docs DROP COLUMN embedding_blob,DROP COLUMN embedding_text,ADD COLUMN embedding vector(384)`);
  const entries=docs.map((d,i)=>({...d,vector:embedded[i]}));
  for(let i=0;i<size-active+size/10;i++){
    entries.push({...noise[i],vector:embedded[docs.length+i],excluded:i<size-active?null:"foreign"});
  }
  // Exact query matches that must never be returned.
  for(const [i,c] of cases.entries()) for(const excluded of ["foreign","deleted","quarantine","superseded"]){
    entries.push({excluded,content:c.question,vector:queries[i],sourceId:excluded+i});
  }
  for(let i=0;i<entries.length;i+=100){
    const params=[];
    const values=entries.slice(i,i+100).map((entry,j)=>{
      const {excluded,content,sourceId,vector}=entry;
      const fields=[i+j+1,excluded==="foreign"?2:1,sourceId,content,excluded==="quarantine"?"x":null,
        excluded==="superseded"?"x":null,excluded==="deleted"?"x":null,encodeEmbedding(vector),JSON.stringify(vector)];
      return "("+fields.map(value=>{params.push(value);return "$"+params.length+(Buffer.isBuffer(value)?"::bytea":"");}).join(",")+")";
    });
    await query(`WITH batch(id,p,src,body,q,s,d,b,v) AS (VALUES ${values.join(",")}),
      inserted AS (INSERT INTO tacit_full.documents
        (id,project_id,source,source_id,content,quarantined_at,superseded_at,source_deleted_at,embedding_blob)
        SELECT id::bigint,p::bigint,'upload',src,body,q,s,d,b::bytea FROM batch)
      INSERT INTO tacit_full.vector_docs
        (id,project_id,source,source_id,content,quarantined_at,superseded_at,source_deleted_at,embedding)
        SELECT id::bigint,p::bigint,'upload',src,body,q,s,d,v::vector FROM batch`,params);
  }
  await query("ANALYZE tacit_full.documents; ANALYZE tacit_full.vector_docs; SET max_parallel_maintenance_workers=0");
  if(sensitivity){
    // Keep IDs, payloads and vectors fixed. Vary only physical order for the rebuild.
    await query(`CREATE INDEX bench_order ON tacit_full.vector_docs (((id*7919)%11003));
      CLUSTER tacit_full.vector_docs USING bench_order;
      DROP INDEX tacit_full.bench_order;
      ANALYZE tacit_full.vector_docs`);
  }
  const start=performance.now();
  await query(`CREATE INDEX bench_hnsw ON tacit_full.vector_docs USING hnsw (embedding vector_cosine_ops)
    WHERE quarantined_at IS NULL AND superseded_at IS NULL AND source_deleted_at IS NULL AND embedding IS NOT NULL`);
  const buildMs=round(performance.now()-start);
  const {rows:[stats]}=await query(`SELECT pg_relation_size('tacit_full.bench_hnsw') AS bytes,
    pg_total_relation_size('tacit_full.documents') AS baseline,pg_total_relation_size('tacit_full.vector_docs') AS indexed`);
  console.log({size,buildMs,...stats});
  assert.equal(entries.filter(d=>!d.excluded).length,size);
  return entries;
}

async function measure(size){
  console.log("Vector table order:",sensitivity?"permuted":"original");
  const entries=await seed(size);
  const store=postgresMemory(client);
  const results=new Map(modes.map(mode=>[mode,{times:[],hits:new Map()}]));
  const seen=new Set();
  // Rotate order between rounds. Round 0 warms caches. SET/EXPLAIN are untimed.
  for(let roundIndex=0;roundIndex<=4;roundIndex++){
    for(let j=0;j<modes.length;j++){
      const mode=modes[(roundIndex+j)%modes.length];
      const indexed=mode.startsWith("hnsw");
      const data=results.get(mode);
      await query("SET enable_seqscan="+(indexed?"off":"on"));
      if(indexed){
        const breadth=Number(mode.slice(4));
        await query("SET hnsw.ef_search="+breadth);
        assert.equal(Number((await query("SHOW hnsw.ef_search")).rows[0]["hnsw.ef_search"]),breadth);
      }
      if(mode!=="node" && !seen.has(mode)){
        const {text,values}=vectorQuery(indexed?"hnsw":"exact",1,queries[0]);
        const plan=await query("EXPLAIN "+text,values);
        assert.equal(JSON.stringify(plan.rows).includes("bench_hnsw"),indexed,"unexpected vector plan");
        seen.add(mode);
      }
      for(const [i,v] of queries.entries()){
        const start=performance.now();
        const hits=mode==="node"?await store.search(1,v,8):
          (await client.query(vectorQuery(indexed?"hnsw":"exact",1,v))).rows.map(r=>({...r,id:Number(r.id)}));
        const elapsed=performance.now()-start;
        if(roundIndex) data.times.push(elapsed);
        for(const hit of hits){
          const doc=entries[hit.id-1];
          assert.ok(doc && !doc.excluded && doc.sourceId===hit.source_id && doc.content===hit.content,"excluded or mismatched source");
        }
        if(!indexed) assert.equal(hits.length,8);
        if(!roundIndex) data.hits.set(i,hits);
        else assert.deepEqual(hits.map(h=>h.id),data.hits.get(i).map(h=>h.id));
      }
    }
  }
  for(const [mode,{times,hits}] of results){
    const missed=[];
    let total=0,top1=0,short=0;
    for(const [i,c] of cases.entries()){
      const expected=results.get("node").hits.get(i).map(h=>h.id);
      const actual=hits.get(i);
      const {recall,complete}=assess(c,expected,actual);
      if(!complete) missed.push(c.name);
      total+=recall;
      top1+=Number(actual[0]?.id===expected[0]);
      short+=Number(actual.length<8);
    }
    const {medianMs,p95Ms}=latencyStats(times);
    console.log(JSON.stringify({size,mode,samples:times.length,median:round(medianMs),p95:round(p95Ms),
      recall8:round(total/cases.length),top1,short,complete:cases.length-missed.length,missed}));
  }
}
try{
  await client.connect();
  console.log((await query("SELECT current_setting('server_version') AS postgres,extversion FROM pg_extension WHERE extname='vector'")).rows[0]);
  for(const size of sizes) await measure(size);
}finally{
  try{await client.end();}finally{await instance.stop();}
}
