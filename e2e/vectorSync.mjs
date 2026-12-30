import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {Pool} from "pg";
import {startPostgres} from "./postgres.mjs";

const require=createRequire(import.meta.url);
const {postgresMemory}=require("../lib/memoryStore.ts");
const {encodeEmbedding}=require("../lib/embeddings.ts");
const instance=await startPostgres(null,async admin=>{
  await admin.query(readFileSync("scripts/postgres-core.sql","utf8").replaceAll("tacit_core","tacit_full"));
  await admin.query(readFileSync("scripts/postgres-vector.sql","utf8"));
  await admin.query(readFileSync("scripts/postgres-vector-sync.sql","utf8"));
},{vector:true});
const pool=new Pool({host:"127.0.0.1",port:Number(instance.config.TACIT_REHEARSAL_PORT),
  database:"tacit_rehearsal",user:"tacit_app",password:instance.config.TACIT_REHEARSAL_PASSWORD,max:12});
const x=[1,...Array(383).fill(0)],y=x.with(0,0).with(1,1);
const q=(text,args)=>pool.query(text,args);
const update="UPDATE tacit_full.documents SET content=$1,embedding_blob=$2 WHERE id=1";
async function check(expected){
  let calls=0;
  const hits=await postgresMemory({query:(...args)=>{calls++;return q(...args);}},undefined,"exact").search(1,x,8);
  assert.equal(calls,1);
  const a=hits.find(h=>h.id===1);
  assert.equal(hits.length,2);
  assert.equal(a.score,a.content==="x"?1:0);
  if(expected) assert.equal(a.content,expected);
}
try{
  await q("INSERT INTO tacit_full.teams(id,name) VALUES(1,'sample')");
  await q("INSERT INTO tacit_full.projects(id,name,team_id) VALUES(1,'A',1),(2,'B',1)");
  await q(`INSERT INTO tacit_full.documents(id,project_id,source,content,embedding_blob,embedding_text)
    VALUES(1,1,'upload','x',$1,NULL),(2,1,'jira','y',NULL,$2),(3,2,'upload','hidden',$1,NULL)`,[encodeEmbedding(x),JSON.stringify(y)]);
  await check("x");
  const writer=await pool.connect();
  try{
    await writer.query("BEGIN");
    await writer.query(update,["y",encodeEmbedding(y)]);
    await Promise.all(Array.from({length:10},()=>check("x")));
    await writer.query("ROLLBACK");
    await check("x");
  }finally{writer.release();}
  const start=performance.now();
  await Promise.all([...(Array.from({length:10},async()=>{
    for(let i=0;i<20;i++) await check();
  })),(async()=>{
    for(let i=0;i<41;i++) await q(update,i%2?["x",encodeEmbedding(x)]:["y",encodeEmbedding(y)]);
  })()]);
  console.log("200 searches and 41 updates ms",Math.round(performance.now()-start));
  await check("y");
  for(const field of ["source_deleted_at","quarantined_at","superseded_at"]){
    await q("UPDATE tacit_full.documents SET "+field+"='now' WHERE id=1");
    assert.equal((await q("SELECT * FROM tacit_full.document_vectors WHERE document_id=1")).rowCount,0);
    await q("UPDATE tacit_full.documents SET "+field+"=NULL WHERE id=1");
    await check("y");
  }
  const floats=Array.from({length:384},(_,i)=>Math.fround(Math.sin(i)/10));
  await q(update,["mixed",encodeEmbedding(floats)]);
  const saved=(await q("SELECT embedding::text AS v FROM tacit_full.document_vectors WHERE document_id=1")).rows[0];
  assert.deepEqual(JSON.parse(saved.v).map(Math.fround),floats);
  for(const blob of [null,Buffer.alloc(3),encodeEmbedding(x.map(()=>0)),encodeEmbedding(x.with(1,NaN))]){
    await q(update,["bad",blob]);
    assert.equal((await q("SELECT * FROM tacit_full.document_vectors WHERE document_id=1")).rowCount,0);
  }
  for(const value of ["invalid","[1]",JSON.stringify(x.with(2,null))]){
    await q("UPDATE tacit_full.documents SET embedding_text=$1 WHERE id=2",[value]);
    assert.equal((await q("SELECT * FROM tacit_full.document_vectors WHERE document_id=2")).rowCount,0);
  }
  await q("DELETE FROM tacit_full.documents WHERE id=3");
  assert.equal((await q("SELECT * FROM tacit_full.document_vectors")).rowCount,0);
}finally{try{await pool.end();}finally{await instance.stop();}}
