import test from "node:test";
import assert from "node:assert/strict";
import {postgresMemory} from "../lib/memoryStore";
import {requireProjectId} from "../lib/projectScope";

const project=requireProjectId(7);
const v=Array(384).fill(0.25);

test("exact retrieval scopes, ranks and hydrates in one parameterized query",async()=>{
  const calls:string[]=[];
  const store=postgresMemory({async query(text,args){
    calls.push(text);
    assert.deepEqual(args,[7,JSON.stringify(v),3]);
    assert.match(text,/project_id=\$1/);
    assert.match(text,/quarantined_at IS NULL AND superseded_at IS NULL AND source_deleted_at IS NULL/);
    assert.match(text,/<=>/);
    assert.match(text,/NULLS FIRST.*id.*LIMIT \$3/);
    return {rows:[{id:"9",score:0.8,content:"hit"}]};
  }},undefined,"exact");
  assert.deepEqual(await store.search(project,v,3),[{id:9,score:0.8,content:"hit"}]);
  assert.equal(calls.length,1);
  assert.deepEqual(await store.search(project,v,0),[]);
  await assert.rejects(store.search(0 as typeof project,v,3));
  assert.equal(calls.length,1);
});

test("incomplete coverage retries the whole project using original embeddings",async()=>{
  let count=0;
  const store=postgresMemory({async query(text){
    count++;
    if(text.includes("<=>")) return {rows:[{id:"1",score:null}]};
    if(text.includes("embedding_blob")) return {rows:[{id:"2",embedding_text:JSON.stringify(v)}]};
    return {rows:[{id:"2",content:"legacy"}]};
  }},undefined,"exact");
  assert.equal((await store.search(project,v,1))[0].id,2);
  assert.equal(count,3);
});

test("default search and incompatible queries never require the extension",async()=>{
  const pg={async query(text:string){
    assert.doesNotMatch(text,/<=>/);
    return {rows:[]};
  }};
  await postgresMemory(pg).search(project,v,8);
  for(const query of [[1],v.with(0,NaN),v.map(()=>0),v.with(1,1e100)])
    await postgresMemory(pg,undefined,"exact").search(project,query,8);
});
