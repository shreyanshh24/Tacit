import assert from "node:assert/strict";
import {after,mock,test} from "node:test";
import {openSqliteFixture} from "./sqliteFixture";

const {db,close}=openSqliteFixture();
after(close);
db.exec("INSERT INTO teams(id,name) VALUES(1,'A'); INSERT INTO members(id,team_id,name) VALUES(1,1,'Test'); INSERT INTO projects(id,team_id,name) VALUES(1,1,'Private project')");
mock.module("../lib/session",{namedExports:{getSession:async()=>({teamId:1,memberId:1,projectId:1})}});
mock.module("../lib/embeddings",{namedExports:{embed:async()=>[1,0]}});
process.env.TACIT_DB_MODE="verify-postgres";

test("verification without credentials returns a safe error instead of silently serving SQLite",async()=>{
  const projects=await import("../app/api/projects/route");
  const conversations=await import("../app/api/conversations/route");
  for (const route of [projects,conversations]) {
    const response=await route.GET();
    assert.equal(response.status,503);
    assert.doesNotMatch(await response.text(),/Private project|password|\.env|SELECT/i);
  }
});

test("Capture and memory reject an unavailable snapshot without leaking project data",async()=>{
  const capture=await import("../app/api/capture/route");
  const memory=await import("../app/api/memory/route");
  const foresight=await import("../app/api/foresight/route");
  const request=()=>new Request("http://localhost/api/memory",{
    method:"POST",body:JSON.stringify({question:"test",proposal:"test"}),
  });
  for(const result of [await capture.GET(),await memory.POST(request()),await foresight.POST(request())]){
    assert.equal(result.status,503);
    assert.doesNotMatch(await result.text(),/Private project|password|\.env|SELECT/i);
  }
});

test("a missing graph snapshot fails safely for decisions and plan baselines",async()=>{
  const decisions=await import("../app/api/decisions/route");
  const plans=await import("../app/api/assumptions/route");
  assert.equal((await decisions.GET()).status,503);
  const response=await plans.POST(new Request("http://localhost/api/assumptions",{
    method:"POST",body:JSON.stringify({plan:"Deploy PAY-1"}),
  }));
  assert.equal(response.status,503);
  assert.equal(db.prepare("SELECT count(*) FROM plans").pluck().get(),0);
});
