import test from "node:test";
import assert from "node:assert/strict";
import {vectorRanking} from "../lib/databaseMode";
import {verifyManifest} from "../scripts/vectorCutover";

test("only a confirmed pgvector primary defaults to exact search, with a Node rollback",()=>{
  assert.equal(vectorRanking(undefined,undefined),"node");
  assert.equal(vectorRanking("exact",undefined),"exact");
  assert.equal(vectorRanking("exact","node"),"node");
  assert.equal(vectorRanking(undefined,"exact"),"exact");
  assert.throws(()=>vectorRanking("partial",undefined));
});

test("reject lost, extra or changed data and sequences even at identical row counts",()=>{
  const source={projects:["one","two"],projects_id_seq:["2,true"]};
  verifyManifest(source,{...source});
  const copies:Record<string,string[]>[]=[{projects:["one","changed"],projects_id_seq:["2,true"]},
    {...source,extra:[]},{projects:source.projects},{...source,projects_id_seq:["2,false"]}];
  for(const copy of copies){
    assert.throws(()=>verifyManifest(source,copy),/mismatch/);
  }
  assert.throws(()=>verifyManifest({},{}));
});
