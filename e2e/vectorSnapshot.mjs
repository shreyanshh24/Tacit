import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {Client} from "pg";
import {pipeline,env} from "@xenova/transformers";
import {startPostgres} from "./postgres.mjs";

const require=createRequire(import.meta.url);
const {primaryPool}=require("../lib/postgresPrimary.ts");
const {databaseMode}=require("../lib/databaseMode.ts");
const {postgresMemory,usableVector}=require("../lib/memoryStore.ts");
const {decodeEmbedding}=require("../lib/embeddings.ts");
const {refreshVectors}=require("../scripts/refreshVectors.ts");
const {readSnapshot,checkTarget,verifyRanking}=require("../scripts/vectorSnapshot.ts");
const {labeledCases}=require("../scripts/evalCorpus.ts");

async function snapshot(){
  if(databaseMode()!=="postgres") throw Error("Expected promoted local PostgreSQL");
  const pool=primaryPool();
  try{
    const source=await pool.connect();
    try{return await readSnapshot(source);}finally{source.release(true);}
  }finally{await pool.end();}
}

async function run(){
  const original=await snapshot();
  const {projects,rows}=original;
  const eligible=rows.filter(r=>!r.quarantined&&!r.superseded&&!r.deleted);
  const embedded=eligible.filter(r=>r.embedding_blob!==null||r.embedding_text!==null);
  console.log({projects:projects.length,documents:rows.length,excluded:rows.length-eligible.length,
    missing:eligible.length-embedded.length,binary:embedded.filter(r=>r.embedding_blob!==null).length,
    legacy:embedded.filter(r=>r.embedding_text!==null).length});
  if(!embedded.length) throw Error("No active embeddings to verify");
  const expected=new Map();
  for(const r of embedded){
    const vector=decodeEmbedding(r.embedding_blob??r.embedding_text);
    if(!vector||!usableVector(vector)) throw Error("Incompatible active embedding. Migration blocked");
    expected.set(r.id,{project:r.project_id,vector});
  }
  env.allowRemoteModels=false;
  const model=await pipeline("feature-extraction","Xenova/all-MiniLM-L6-v2");
  const questions=labeledCases().map(c=>c.question);
  const queries=(await model(questions,{pooling:"mean",normalize:true})).tolist();
  queries.push(...Array.from(expected.values(),entry=>entry.vector));
  const instance=await startPostgres(null,async admin=>{
    await admin.query(readFileSync("scripts/postgres-core.sql","utf8").replaceAll("tacit_core","tacit_full"));
    await admin.query(readFileSync("scripts/postgres-vector.sql","utf8"));
  },{vector:true});
  const port=Number(instance.config.TACIT_REHEARSAL_PORT);
  const db=new Client({host:"127.0.0.1",port,database:"tacit_rehearsal",user:"tacit_app",
    password:instance.config.TACIT_REHEARSAL_PASSWORD});
  try{
    checkTarget(port,"tacit_rehearsal");
    await db.connect();
    checkTarget(port,(await db.query("SELECT current_database() AS name")).rows[0].name);
    await db.query("INSERT INTO tacit_full.teams(id,name) VALUES(1,'pilot')");
    for(const project of projects)
      await db.query("INSERT INTO tacit_full.projects(id,team_id,name) VALUES($1,1,'pilot')",[project]);
    for(const r of rows)
      await db.query(`INSERT INTO tacit_full.documents(id,project_id,source,content,embedding_blob,embedding_text,
        quarantined_at,superseded_at,source_deleted_at) VALUES($1,$2,'upload','masked',$3,$4,$5,$6,$7)`,
        [r.id,r.project_id,r.embedding_blob,r.embedding_text,...[r.quarantined,r.superseded,r.deleted].map(flag=>flag?"x":null)]);
    const baseline=postgresMemory(db);
    let calls=0,checks=0,maxDelta=0,nonempty=0;
    const exact=postgresMemory({query:(...args)=>{calls++;return db.query(...args);}},undefined,"exact");
    for(const project of projects){
      const {skipped}=await refreshVectors(db,project);
      assert.equal(skipped,0);
      assert.deepEqual(await refreshVectors(db,project),{inserted:0,skipped:0});
    }
    const stored=(await db.query("SELECT document_id,project_id,embedding::text AS v FROM tacit_full.document_vectors")).rows;
    assert.equal(stored.length,expected.size);
    for(const r of stored){
      const item=expected.get(r.document_id);
      assert.equal(item?.project,r.project_id);
      assert.deepEqual(Float32Array.from(JSON.parse(r.v)),Float32Array.from(item.vector));
    }
    assert.deepEqual(await readSnapshot(db),original);
    for(const project of projects){
      const count=embedded.filter(r=>Number(r.project_id)===project).length;
      console.log("Project ordinal",projects.indexOf(project)+1,"active vectors",count);
      for(const vector of queries) for(const limit of [1,3,8]){
        const reference=await baseline.search(project,vector,limit);
        calls=0;
        const hits=await exact.search(project,vector,limit);
        assert.equal(hits.length,Math.min(count,limit));
        for(const hit of hits) assert.equal(Number(expected.get(String(hit.id))?.project),project);
        maxDelta=Math.max(maxDelta,verifyRanking(reference,hits,calls));
        checks++;
        if(hits.length) nonempty++;
      }
    }
    console.log({migrated:stored.length,questions:questions.length,documentProbes:expected.size,checks,nonempty,maxDelta});
  }finally{
    try{await db.end();}finally{await instance.stop();}
  }
}

// Never dump query parameters, assertion payloads or PostgreSQL row details.
run().catch(error=>{
  console.error("Snapshot rehearsal failed",error.code??"validation",error.stack?.split("\n").find(line=>line.includes("at ")&&line.includes("vectorSnapshot.")));
  process.exitCode=1;
});
