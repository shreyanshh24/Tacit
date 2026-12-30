import test from "node:test";
import assert from "node:assert/strict";
import {labeledCases} from "../scripts/evalCorpus";

test("recall measures missing neighbors separately from required evidence",async()=>{
  const {assess}=await import("../scripts/pgvectorBenchmark");
  const example=labeledCases().find(c=>c.name==="two-sources")!;
  const hits=example.docs.map((doc,i)=>({id:i+1,source_id:doc.sourceId,content:doc.content}));
  assert.deepEqual(assess(example,[1,2,3],hits),{recall:2/3,complete:true});
  assert.deepEqual(assess(example,[1,2],hits.slice(0,1)),{recall:0.5,complete:false});
  assert.equal(assess(example,[1,2],[...hits.slice(0,1),{...hits[1],content:"wrong version"}]).complete,false);
  assert.throws(()=>assess(example,[1,2],[hits[0],hits[0]]),/duplicate/i);
});

test("vector queries require scope, reject malformed inputs and exclude archived rows",async()=>{
  const {vectorQuery}=await import("../scripts/pgvectorBenchmark");
  const v=Array(384).fill(0.25);
  assert.throws(()=>vectorQuery("exact",0,v));
  for(const invalid of [[],[1,2],Array(384).fill(0),v.with(0,NaN),v.with(0,Infinity)]){
    assert.throws(()=>vectorQuery("exact",1,invalid));
  }
  for(const mode of ["exact","hnsw"] as const){
    const {text,values}=vectorQuery(mode,22,v);
    assert.equal(values[0],22);
    assert.match(text,/project_id\s*=\s*\$1/);
    for(const field of ["superseded_at","source_deleted_at","quarantined_at"]) assert.ok(text.includes(field+" IS NULL"));
    assert.match(text,/<=>/);
    assert.match(text,/LIMIT 8/);
  }
});
