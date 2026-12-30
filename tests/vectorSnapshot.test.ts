import test from "node:test";
import assert from "node:assert/strict";
import {readSnapshot,verifyRanking,checkTarget} from "../scripts/vectorSnapshot";

test("snapshot is read only, excludes document text and rolls back on failure",async()=>{
  const calls:string[]=[];
  await assert.rejects(readSnapshot({async query(sql:string){
    calls.push(sql);
    if(sql.includes("documents")) throw Error("interrupted");
    return {rows:[]};
  }}),/interrupted/);
  assert.match(calls[0],/REPEATABLE READ READ ONLY/);
  assert.equal(calls.at(-1),"ROLLBACK");
  assert.doesNotMatch(calls.join(" "),/content|author|title|SELECT \*|INSERT|UPDATE|DELETE\s+FROM/i);
});

test("reject live ports and databases as migration targets",()=>{
  assert.throws(()=>checkTarget(55433,"tacit_rehearsal"));
  assert.throws(()=>checkTarget(55432,"tacit_rehearsal"));
  assert.throws(()=>checkTarget(40000,"tacit"));
  checkTarget(40000,"tacit_rehearsal");
});

test("parity requires real vector execution, ordered IDs and finite close scores",()=>{
  const hits=[{id:1,score:1},{id:3,score:0.25}];
  assert.ok(verifyRanking(hits,[hits[0],{id:3,score:0.2500001}],1)>0);
  for(const wrong of [hits.slice(1),hits.toReversed(),[hits[0],hits[0]],
    [hits[0],{id:3,score:NaN}],[hits[0],{id:3,score:0.26}]])
    assert.throws(()=>verifyRanking(hits,wrong,1));
  assert.throws(()=>verifyRanking(hits,hits,3));
});
