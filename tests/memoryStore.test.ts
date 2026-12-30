import {after,test} from "node:test";
import assert from "node:assert/strict";
import {writeFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
import {copyFull} from "../scripts/postgresCore";
import {openSqliteFixture} from "./sqliteFixture";
import {requireProjectId} from "../lib/projectScope";

const {db,close}=openSqliteFixture();
after(close);
const project=requireProjectId(1);
db.exec(`
INSERT INTO teams(id,name) VALUES(1,'A'),(2,'B');
INSERT INTO members(id,team_id,name) VALUES(1,1,'Alice'),(2,2,'Bob');
INSERT INTO projects(id,team_id,name) VALUES(1,1,'Mine'),(2,2,'Other');
INSERT INTO documents(id,source,source_id,content,embedding,project_id) VALUES
 (1,'jira','AB-1','mine','[1,0]',1),(2,'jira','AB-1','foreign','[1,0]',2),
 (3,'upload','UPLOAD-2','see ab-1',X'000000000000803F',1),
 (4,'docs','old','old','[1,0]',1),(5,'docs','hidden','hidden','[1,0]',1);
UPDATE documents SET superseded_at='then' WHERE id=4;
UPDATE documents SET quarantined_at='then' WHERE id=5;`);

test("SQLite and PostgreSQL agree on active vectors, exact sources, captures and project isolation",async()=>{
  const {sqliteMemory,postgresMemory}=await import("../lib/memoryStore");
  const pg=new PGlite();
  try {
    await copyFull(db.name,pg);
    const local=sqliteMemory(db), remote=postgresMemory(pg,work=>pg.transaction(work));
    for(const store of [local,remote]){
      assert.deepEqual((await store.search(project,[0,1],8)).map(d=>d.id),[3,1]);
      assert.deepEqual((await store.lookup(project,{ids:[2,4,5]})),[]);
      assert.deepEqual((await store.lookup(project,{exact:"AB-1"})).map(d=>d.content),["mine"]);
      assert.deepEqual((await store.lookup(project,{mention:"AB-1"})).map(d=>d.id),[3]);
      assert.equal((await store.versions(project,{id:4}))[0].content,"old");
      assert.deepEqual(await store.versions(project,{id:2}),[]);
      assert.deepEqual(await store.versions(project,{path:"old"}),[]);
      assert.equal((await store.versions(project,{id:5}))[0].quarantined_at,"then");
      const note={title:"O'Brien ?",content:"private",ts:"today",embedding:Buffer.from([0,0,128,63,0,0,0,0]),key:null,url:null};
      await assert.rejects(store.capture(project,2,note));
      const ref=await store.capture(project,1,note);
      assert.notEqual(ref,"UPLOAD-2");
      const captures=await store.captures(project);
      assert.equal(captures.length,2);
      assert.equal(captures[0].member_name,"Alice");
      assert.equal(captures[0].source_id,ref);
      assert.ok(!("embedding" in captures[0]));
    }
    const example={source:"docs",source_id:"demo",author:"Test",ts:"today",title:"Demo",content:"demo",embedding:Buffer.from([0,0,128,63,0,0,0,0])};
    for(const store of [local,remote]){
      assert.equal(await store.seed(project,[example]),1);
      assert.equal(await store.seed(project,[example]),0);
    }
    assert.deepEqual(await local.search(project,[1,0],8),await remote.search(project,[1,0],8));
  } finally {await pg.close();}
});

test("an empty demo import preserves other projects, saved versions and captures",async()=>{
  writeFileSync("data/seed.json",JSON.stringify({documents:[]}));
  const {runIngest}=await import("../lib/ingest");
  const snapshot=()=>db.prepare("SELECT * FROM documents ORDER BY id").all();
  const before=snapshot();
  await runIngest(project);
  assert.deepEqual(snapshot(),before);
});
