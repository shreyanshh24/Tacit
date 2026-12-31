import {test} from "node:test";
import assert from "node:assert/strict";
import {PGlite} from "@electric-sql/pglite";
import {openSqliteFixture} from "./sqliteFixture";
import {copyFull} from "../scripts/postgresCore";
import {inventory} from "../scripts/databaseDependencies";



test("no route or live feature opens SQLite directly",()=>{
  assert.deepEqual(inventory().filter(path=>path.startsWith("app/") ||
    /^lib\/(activity|activityAccess|retrieval|sources|needsReview|chatSources|documentSyncStore|deletionSafety|sourceReviewAcknowledgments)\.ts$/.test(path)),[]);
});

test("collaboration, review, sync and safe deletion work on both databases",async t=>{
  const {db,close}=openSqliteFixture();
  t.after(close);
  const {sqliteFeatures,postgresFeatures}=await import("../lib/featureStore");
  const pg=new PGlite();
  try{
    await copyFull(db.name,pg);
    const stores=[sqliteFeatures(db),postgresFeatures(pg,fn=>pg.transaction(fn))];
    for(const store of stores){
      const team=await store.createTeam("Test");
      const me=await store.addMember(team.id,"Reviewer",null,"Member");
      assert.equal(me?.role,"Admin");
      const other=await store.createTeam("Other");
      const outsider=await store.addMember(other.id,"Outside",null,"Member");
      const project=await store.sample(team.id,me!.id,"Sample");
      assert.equal((await store.sample(team.id,me!.id,"Sample")).id,project.id);
      const session={teamId:team.id,memberId:me!.id,projectId:project.id};
      await store.log(session,{type:"memory",title:"a private question"});
      assert.deepEqual(await store.feed(session),[]);
      const id=await store.log(session,{type:"capture"});
      assert.equal(await store.access({...session,teamId:other.id},id),false);
      assert.equal(await store.tags(team.id,id,"add",outsider!.id),null);
      await store.tags(team.id,id,"add",me!.id);
      assert.equal((await store.tags(team.id,id,"add",me!.id))?.length,1);
      await store.comment(team.id,id,me!.id,"hello");
      assert.equal((await store.feed(session))[0].comment_count,1);
      const doc={source:"docs" as const,source_id:"docs/test.md",content:"one",title:"A",ts:"2026-01-01",embedding:Buffer.alloc(4)};
      await store.publish(project.id,[],[doc],()=>"present");
      const first=await store.snapshot(project.id);
      assert.equal(first.length,1);
      await store.publish(project.id,first,[doc],()=>"present");
      assert.deepEqual(await store.snapshot(project.id),first);
      // A failed second insert must roll back the first replacement.
      await assert.rejects(async()=>store.publish(project.id,first,[
        {...doc,content:"replacement"},{...doc,source_id:"docs/invalid.md",content:null as unknown as string},
      ],()=>"present"));
      assert.deepEqual(await store.snapshot(project.id),first);
      const answer=await store.answer(project.id,1,null,JSON.stringify([{document_id:first[0].id,source_id:doc.source_id}]));
      assert.equal(answer.sources?.[0].content,"one");
      assert.deepEqual(await store.list(project.id,me!.id),{items:[],reviewedItems:[]});
      assert.equal((await store.remove("project",project.id,other.id,outsider!.id))?.status,404);
      assert.equal(await store.remove("project",project.id,team.id,me!.id),undefined);
      assert.deepEqual(await store.feed(session),[]);
      const {id:p}=await store.sample(team.id,me!.id,"History");
      await store.publish(p,[],[doc],()=>"present");
      const [original]=await store.snapshot(p);
      const insert="INSERT INTO decisions(project_id,title,source_ids,source_document_id) VALUES";
      if(store===stores[0]){
        db.prepare(insert+"(?,?,?,?)").run(p,"Saved",'["docs/test.md"]',original.id);
        db.prepare(insert+"(?,?,?,?)").run(p,"Legacy",'["docs/old.md"]',null);
      }else{
        await pg.query(insert.replace("INTO decisions","INTO tacit_full.decisions")+"($1,$2,$3,$4),($1,$5,$6,NULL)",
          [p,"Saved",'["docs/test.md"]',original.id,"Legacy",'["docs/old.md"]']);
      }
      await store.publish(p,[original],[{...doc,content:"two"}],()=>"present");
      const versions=await store.snapshot(p);
      assert.equal(versions.length,2);
      await store.publish(p,versions,[],()=>"missing");
      const saved=await store.answer(p,3,null,JSON.stringify([{document_id:original.id,source_id:doc.source_id}]));
      assert.equal(saved.sources?.[0].content,"one");
      assert.ok(saved.sources?.[0].source_deleted_at);
      const [legacy]=(await store.list(p,me!.id)).items;
      assert.equal(legacy.title,"Legacy");
      const version=(await store.decision(p,legacy.id,["docs/old.md"],null)).sourceReviewState!.version;
      assert.equal((await store.mark(p,"decision",legacy.id,outsider!.id,version)).status,403);
      assert.equal((await store.mark(p,"decision",legacy.id,me!.id,version)).status,200);
      const [marked]=(await store.list(p,me!.id)).reviewedItems;
      assert.equal(marked.reviewedBy,"Reviewer");
      assert.equal(await store.undo(p,"decision",legacy.id,outsider!.id,marked.undoToken!),"forbidden");
      assert.equal(await store.undo(p,"decision",legacy.id,me!.id,marked.undoToken!),"undone");
      assert.equal((await store.list(p,me!.id)).items.length,1);
    }
  }finally{await pg.close();}
});
