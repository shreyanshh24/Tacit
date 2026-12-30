import assert from "node:assert/strict";
import {after,test} from "node:test";
import {PGlite} from "@electric-sql/pglite";
import {copyFull} from "../scripts/postgresCore";
import {openSqliteFixture} from "./sqliteFixture";

const {db,close}=openSqliteFixture();
after(close);
db.exec(`
  INSERT INTO teams(id,name) VALUES(1,'A'),(2,'B');
  INSERT INTO members(id,team_id,name) VALUES(10,1,'First'),(20,2,'Other');
  INSERT INTO projects(id,team_id,name,jira_token) VALUES(1,1,'Alpha','private'),(2,2,'Beta',null);
  INSERT INTO google_accounts VALUES('sub',10,1);
  INSERT INTO auth_sessions VALUES('old',10,1,200);
  INSERT INTO chat_conversations(id,project_id,title) VALUES(1,1,'New chat'),(2,2,'Other');
`);
const scope={teamId:1,memberId:10,projectId:1};
test("both adapters preserve login identity, expiry, revocation, one-shot challenges and scoped chat",async()=>{
  const {sqliteAccess,postgresAccess}=await import("../lib/authChatStore");
  const pg=new PGlite();
  try {
    await copyFull(db.name,pg);
    for(const s of [sqliteAccess(db),postgresAccess(pg,work=>pg.transaction(work))]){
      assert.deepEqual(await s.session("old",100),scope);
      assert.equal(await s.session("old",200),null);
      await s.issue("previous","browser","nonce",100);
      assert.equal(await s.claim("browser","wrong",101),false);
      assert.equal(await s.claim("browser","nonce",101),true);
      assert.equal(await s.claim("browser","nonce",101),false);
      await s.login("sub","a@example.com","A","old","new",100,300);
      assert.equal(await s.session("old",101),null);
      assert.equal(await s.select("new",{...scope,projectId:2},101),false);
      assert.equal(await s.select("new",scope,101),true);
      assert.deepEqual(await s.session("new",101),scope);
      assert.ok(!("jira_token" in (await s.hydrate(scope)).project!));
      await s.revoke("new");
      assert.equal(await s.session("new",101),null);
      await s.login("other","a@example.com","New","","fresh",101,300);
      const fresh=await s.hydrate((await s.session("fresh",102))!);
      assert.notEqual(fresh.session.memberId,10);
      assert.ok(fresh.team?.created_at && fresh.member?.created_at,"missing signup dates");
      await assert.rejects(s.beginTurn(scope,2,"memory","no"));
      await assert.rejects(s.beginTurn({...scope,memberId:20},null,"memory","no"));
      const {assistantMessageId:id}=await s.beginTurn(scope,1,"memory","O'Brien ?");
      assert.equal(await s.history({...scope,projectId:2},1),null);
      await s.update(2,id,{content:"foreign"});
      assert.equal((await s.history(scope,1))?.messages[1].content,"");
      await s.update(1,id,{content:"ok",done:true});
      await s.update(1,id,{error:"late"});
      assert.deepEqual((await s.history(scope,1))?.messages.map(m=>m.content),["O'Brien ?","ok"]);
    }
  } finally {await pg.close();}
});

test("failed assistant insert rolls back question and conversation",async()=>{
  const {sqliteAccess}=await import("../lib/authChatStore");
  db.exec(`CREATE TRIGGER fail BEFORE INSERT ON chat_messages WHEN new.role='assistant'
    BEGIN SELECT RAISE(ABORT,'forced'); END`);
  const count=()=>db.prepare("SELECT count(*) FROM chat_conversations").get();
  const before=count();
  await assert.rejects(sqliteAccess(db).beginTurn(scope,null,"memory","rollback"),/forced/);
  assert.deepEqual(count(),before);
  assert.equal(db.prepare("SELECT id FROM chat_messages WHERE content='rollback'").get(),undefined);
});
