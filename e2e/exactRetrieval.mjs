import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {Client} from "pg";
import {startPostgres} from "./postgres.mjs";

const require=createRequire(import.meta.url);
const {postgresMemory}=require("../lib/memoryStore.ts");
const {encodeEmbedding}=require("../lib/embeddings.ts");
const {refreshVectors}=require("../scripts/refreshVectors.ts");
const instance=await startPostgres(null,async admin=>{
  await admin.query(readFileSync("scripts/postgres-core.sql","utf8").replaceAll("tacit_core","tacit_full"));
  await admin.query(readFileSync("scripts/postgres-vector.sql","utf8"));
},{vector:true});
const db=new Client({host:"127.0.0.1",port:Number(instance.config.TACIT_REHEARSAL_PORT),
  database:"tacit_rehearsal",user:"tacit_app",password:instance.config.TACIT_REHEARSAL_PASSWORD});
try{
  await db.connect();
  const q=(sql,args)=>db.query(sql,args);
  const x=[1,...Array(383).fill(0)],y=x.with(0,0).with(1,1);
  await q("INSERT INTO tacit_full.teams(id,name) VALUES(1,'sample')");
  await q("INSERT INTO tacit_full.projects(id,name,team_id) VALUES(1,'A',1),(2,'B',1)");
  await q(`INSERT INTO tacit_full.documents(id,project_id,source,content,embedding_blob,embedding_text,quarantined_at,superseded_at,source_deleted_at)
    VALUES (1,1,'upload','legacy',NULL,$1,NULL,NULL,NULL),
    (2,1,'upload','equal',$2,NULL,NULL,NULL,NULL),(3,1,'upload','other',$3,NULL,NULL,NULL,NULL),
    (4,2,'upload','foreign',$2,NULL,NULL,NULL,NULL),(5,1,'upload','blocked',$2,NULL,'x',NULL,NULL),
    (6,1,'upload','old',$2,NULL,NULL,'x',NULL),(7,1,'upload','gone',$2,NULL,NULL,NULL,'x')`,
    [JSON.stringify(x),encodeEmbedding(x),encodeEmbedding(y)]);
  const baseline=postgresMemory(db);
  let calls=0;
  const exact=postgresMemory({query:(...args)=>{calls++;return q(...args);}},undefined,"exact");
  async function compare(limit,expectedCalls){
    calls=0;
    const hits=await exact.search(1,x,limit);
    assert.equal(calls,expectedCalls);
    assert.deepEqual(hits,await baseline.search(1,x,limit));
    return hits.map(h=>h.id);
  }
  assert.deepEqual(await compare(1,3),[1]);
  await refreshVectors(db,1);
  assert.deepEqual(await compare(8,1),[1,2,3]);
  await q("UPDATE tacit_full.documents SET embedding_blob=$1 WHERE id=2",[encodeEmbedding(y)]);
  await compare(1,3);
  await refreshVectors(db,1);
  await compare(2,1);
  await q("UPDATE tacit_full.documents SET embedding_text='invalid' WHERE id=1");
  await refreshVectors(db,1);
  assert.deepEqual(await compare(8,3),[2,3]);
  for(const value of [Array(384).fill(0),[1,2]]){
    await q("UPDATE tacit_full.documents SET embedding_text=$1 WHERE id=1",[JSON.stringify(value)]);
    assert.deepEqual(await refreshVectors(db,1),{inserted:0,skipped:1});
    await compare(8,3);
  }
  await q("UPDATE tacit_full.documents SET embedding_text=$1 WHERE id=1",[JSON.stringify(x)]);
  const racing={async query(sql,args){
    if(sql.startsWith("INSERT")) await q("UPDATE tacit_full.documents SET embedding_text=$1 WHERE id=1",[JSON.stringify(y)]);
    return q(sql,args);
  }};
  assert.deepEqual(await refreshVectors(racing,1),{inserted:0,skipped:1});
  await compare(8,3);
  assert.deepEqual(await refreshVectors(db,1),{inserted:1,skipped:0});
  await compare(8,1);
  await q("UPDATE tacit_full.documents SET embedding_text=$1 WHERE id=1",[JSON.stringify(x)]);
  const archiving={async query(sql,args){
    if(sql.startsWith("INSERT")) await q("UPDATE tacit_full.documents SET source_deleted_at='now' WHERE id=1");
    return q(sql,args);
  }};
  assert.deepEqual(await refreshVectors(archiving,1),{inserted:0,skipped:1});
  console.log("Exact retrieval parity, scope, ties, invalidation and fallback passed");
}finally{
  try{await db.end();}finally{await instance.stop();}
}
