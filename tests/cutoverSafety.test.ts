import {after,beforeEach,mock,test} from "node:test";
import assert from "node:assert/strict";
import {openSqliteFixture} from "./sqliteFixture";

const {db,close}=openSqliteFixture();
after(close);
mock.module("../lib/session",{namedExports:{
  getSession:async()=>({teamId:1,projectId:1,memberId:1}),
  demoMode:async()=>true,clearSession:async()=>{},writeSession:async()=>{},
}});
const request=new Request("http://localhost",{method:"DELETE"});
beforeEach(()=>{
  db.exec(`DELETE FROM agents; DELETE FROM chat_conversations; DELETE FROM projects;
    DELETE FROM activity_tags; DELETE FROM members; DELETE FROM teams;
    INSERT INTO teams(id,name) VALUES(1,'Alpha'),(2,'Other');
    INSERT INTO members(id,team_id,name,role) VALUES(1,1,'Owner','Admin'),(2,2,'Other','Admin'),(3,1,'Peer','Member');
    INSERT INTO projects(id,team_id,owner_member_id,name) VALUES(1,1,1,'Alpha'),(2,2,2,'Other');`);
});

test("an unsupported live mode blocks even cached direct SQLite callers",async()=>{
  const {getDb}=await import("../lib/db");
  const mode=process.env.TACIT_DB_MODE;
  try{
    process.env.TACIT_DB_MODE="postgres";
    assert.throws(()=>getDb(),/TACIT_DB_MODE/);
  }finally{
    if(mode===undefined) delete process.env.TACIT_DB_MODE;
    else process.env.TACIT_DB_MODE=mode;
  }
});

test("demo admins cannot remove another team's member or tags through either URL",async()=>{
  const api=await import("../app/api/teams/[id]/members/[memberId]/route");
  db.exec("INSERT INTO activity_tags(activity_id,member_id) VALUES(9,2)");
  for(const id of ["1","2"]){
    const response=await api.DELETE(request,{params:Promise.resolve({id,memberId:"2"})});
    assert.ok([403,404].includes(response.status));
    assert.ok(db.prepare("SELECT 1 FROM members WHERE id=2").get());
    assert.ok(db.prepare("SELECT 1 FROM activity_tags WHERE member_id=2").get());
  }
  assert.equal((await api.DELETE(request,{params:Promise.resolve({id:"1",memberId:"3"})})).status,200);
});

test("project deletion cannot orphan chat or scheduled agents",async()=>{
  const api=await import("../app/api/projects/[id]/route");
  const remove=()=>api.DELETE(request,{params:Promise.resolve({id:"1"})});
  db.exec("INSERT INTO chat_conversations(project_id,title) VALUES(1,'Keep')");
  assert.equal((await remove()).status,409);
  assert.ok(db.prepare("SELECT id FROM projects WHERE id=1").get());
  db.exec("DELETE FROM chat_conversations; INSERT INTO agents(project_id,type,schedule_cron) VALUES(1,'tester','0 9 * * *')");
  assert.equal((await remove()).status,409);
  db.exec("DELETE FROM agents");
  assert.equal((await remove()).status,200);
  assert.ok(db.prepare("SELECT id FROM projects WHERE id=2").get());
});

test("team and member deletion preserve attributed records",async()=>{
  const team=await import("../app/api/teams/[id]/route");
  const member=await import("../app/api/teams/[id]/members/[memberId]/route");
  db.exec("INSERT INTO chat_conversations(project_id,member_id,title) VALUES(1,3,'Keep')");
  assert.equal((await team.DELETE(request,{params:Promise.resolve({id:"1"})})).status,409);
  assert.equal((await member.DELETE(request,{params:Promise.resolve({id:"1",memberId:"3"})})).status,409);
  assert.equal(db.prepare("SELECT count(*) FROM members").pluck().get(),3);
});
