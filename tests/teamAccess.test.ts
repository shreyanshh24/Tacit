import assert from "node:assert/strict";
import {test} from "node:test";
import {PGlite} from "@electric-sql/pglite";
import {copyFull} from "../scripts/postgresCore";
import {newCode,readCode,readEmail,showCode} from "../lib/projectAccess";
import type {Session} from "../lib/session";
import {openSqliteFixture} from "./sqliteFixture";

test("codes survive however they are typed, and nothing else passes",()=>{
  const code=newCode(max=>max-1);
  assert.equal(code,"ZZZZZZZZ");
  for(const text of ["TACIT-7K4M-Q2WX"," tacit 7k4m q2wx ","7K4MQ2WX"]) assert.equal(readCode(text),"7K4MQ2WX");
  assert.equal(readCode(showCode("7K4MQ2WX")),"7K4MQ2WX");
  for(const text of ["","TACIT-","7K4M","7K4M-Q2W0",null,12345678,"7K4MQ2WX1"]) assert.equal(readCode(text),null);
  assert.equal(readEmail(" Asha@Example.org "),"asha@example.org");
  assert.equal(readEmail("not an email"),null);
});

test("people join one project, see only that project, and keep their chats to themselves",async t=>{
  const {db,close}=openSqliteFixture();
  t.after(close);
  const {sqliteAccess,postgresAccess}=await import("../lib/authChatStore");
  const {sqliteTeams,postgresTeams}=await import("../lib/teamStore");
  const {sqliteFeatures,postgresFeatures}=await import("../lib/featureStore");
  const {sqliteStore,postgresStore}=await import("../lib/database");
  const pg=new PGlite();
  try{
    await copyFull(db.name,pg);
    const tx=<T>(work:(c:PGlite)=>Promise<T>)=>pg.transaction(c=>work(c as unknown as PGlite));
    const engines=[
      {access:sqliteAccess(db),team:sqliteTeams(db),features:sqliteFeatures(db),work:sqliteStore(db)},
      {access:postgresAccess(pg,tx as never),team:postgresTeams(pg,tx as never),features:postgresFeatures(pg,tx as never),work:postgresStore(pg)},
    ];
    for(const {access,team,features,work} of engines){
      const signIn=async(name:string)=>{
        await access.login("sub-"+name,name.toLowerCase()+"@example.org",name,name,name,100,900);
        return (await access.session(name,101))! as {teamId:number;memberId:number;projectId:null};
      };
      const now=async(name:string)=>(await access.session(name,102)) as Session;
      const open=async(name:string,project:number|null)=>access.select(name,project,102);
      const owner=await signIn("Owner"),asha=await signIn("Asha"),ravi=await signIn("Ravi");
      const shop=await work.createProject(owner,"Shop"),secret=await work.createProject(owner,"Secret");
      await team.saveProfile(owner.memberId,"The Owner","Project Manager");
      await team.saveProfile(asha.memberId,"Asha Rao","Engineer");
      await access.login("sub-Asha","asha@example.org","Google name","Asha","Asha",100,900);
      assert.equal((await access.hydrate(await now("Asha"))).member?.name,"Asha Rao","a new sign-in keeps the chosen name");
      assert.equal((await access.hydrate(await now("Asha"))).member?.job,"Engineer");

      // An outsider gets nothing, and only the owner hands out a code.
      assert.equal(await open("Asha",shop.id),false);
      assert.equal(await team.manage(shop.id,asha.memberId),undefined);
      assert.equal(await team.setCode(shop.id,asha.memberId,"AAAAAAAA"),false);
      assert.equal(await team.setCode(shop.id,owner.memberId,"7K4MQ2WX"),true);
      assert.ok("error" in await team.ask(asha.memberId,"BBBBBBBB"));

      // Asking is not joining.
      assert.deepEqual(await team.ask(asha.memberId,"7K4MQ2WX"),{status:"pending",projectId:shop.id,project:"Shop"});
      assert.equal(await open("Asha",shop.id),false);
      const [request]=(await team.manage(shop.id,owner.memberId))!.requests;
      assert.deepEqual([request.accountId,request.name,request.job],[asha.memberId,"Asha Rao","Engineer"]);
      assert.equal(await team.decide(shop.id,asha.memberId,asha.memberId,true),undefined,"nobody approves themselves");
      await team.decide(shop.id,owner.memberId,asha.memberId,false);
      assert.equal((await team.inbox(asha.memberId)).requests[0].status,"declined");
      assert.ok("error" in (await team.decide(shop.id,owner.memberId,asha.memberId,true))!,"a declined request cannot be approved later");
      await team.ask(asha.memberId,"7K4MQ2WX");
      assert.deepEqual(await team.decide(shop.id,owner.memberId,asha.memberId,true),{status:"done"});

      // Inside: this project only, as a guest in the owner's workspace.
      assert.equal(await open("Asha",shop.id),true);
      const guest=await now("Asha");
      assert.equal(guest.teamId,owner.teamId);
      assert.notEqual(guest.memberId,asha.memberId);
      assert.equal(await open("Asha",secret.id),false);
      assert.equal((await access.resolve({...guest,projectId:secret.id})).projectId,null);
      assert.deepEqual((await team.joined(guest.memberId!)).map(p=>p.id),[shop.id]);
      assert.equal((await team.home(guest.memberId!))?.teamId,asha.teamId);
      assert.equal(await team.manage(shop.id,guest.memberId!),undefined);
      const people=await team.people(shop.id,false) as Awaited<ReturnType<ReturnType<typeof postgresTeams>["people"]>>;
      assert.deepEqual(people.map(p=>[p.name,p.job,p.owner,p.guest,p.email]),[["The Owner","Project Manager",true,false,null],["Asha Rao","Engineer",false,true,null]]);
      assert.equal((await team.people(secret.id,true)).length,1);
      const denied=await features.remove("project",shop.id,guest.teamId,guest.memberId);
      assert.equal(denied?.status,403,"a guest cannot delete the project");

      // An invite needs the same email, and no approval.
      assert.deepEqual(await team.invite(shop.id,owner.memberId,"ravi@example.org"),{status:"invited"});
      assert.equal(await team.invite(shop.id,guest.memberId!,"x@example.org"),undefined);
      assert.ok("error" in (await team.answerInvite(asha.memberId,shop.id,true))!,"an invite works only for the invited email");
      assert.equal((await team.inbox(ravi.memberId)).invites[0].from,"The Owner");
      await team.answerInvite(ravi.memberId,shop.id,true);
      assert.equal(await open("Ravi",shop.id),true);
      const ravis=await now("Ravi");

      // Chats are private in every direction, including from the owner.
      await open("Owner",shop.id);
      const boss=await now("Owner");
      const mine={teamId:guest.teamId!,memberId:guest.memberId!,projectId:shop.id};
      const {conversationId:chat,assistantMessageId:answer}=await access.beginTurn(guest,null,"memory","my question");
      await access.update(shop.id,answer,{mode:"memory",meta:'{"sources":[{"source_id":"docs/old.md"}]}'});
      await access.update(shop.id,answer,{content:"ok",done:true});
      assert.equal((await work.conversations(mine)).length,1);
      assert.ok(await access.history(guest,chat));
      for(const other of [ravis,boss]){
        assert.equal(await access.history(other,chat),null);
        assert.equal(await access.owns(other,chat),false);
        await assert.rejects(access.beginTurn(other,chat,"memory","let me in"));
        assert.equal((await work.conversations(other as typeof mine)).length,0);
        assert.equal((await features.list(shop.id,other.memberId!)).items.length,0,"their answers stay out of my Needs Review");
        assert.equal((await features.mark(shop.id,"answer",answer,other.memberId!,"0".repeat(64))).status,404);
      }
      assert.equal((await features.list(shop.id,guest.memberId!)).items.length,1);

      // Shared activity is shared. What started in a chat is not.
      const note=await features.log(guest,{type:"capture",title:"note"});
      const plan=await features.log(guest,{type:"foresight",title:"my plan"});
      const hidden=await features.log({...boss,projectId:secret.id},{type:"capture",title:"secret note"});
      assert.deepEqual((await features.feed(ravis)).map(a=>(a as {id?:number}).id),[note]);
      assert.deepEqual((await features.feed(guest)).map(a=>(a as {id?:number}).id),[plan,note]);
      assert.equal(await features.access(ravis,plan),false);
      assert.equal(await features.access(ravis,hidden),false);
      assert.equal((await features.feed({...boss,projectId:secret.id})).length,1);

      // Removal takes effect on the next request and the work stays.
      assert.equal(await team.remove(shop.id,ravis.memberId!,guest.memberId!),false,"a guest cannot remove another");
      assert.equal(await team.remove(shop.id,owner.memberId,guest.memberId!),true);
      assert.deepEqual(await now("Asha"),{...asha,projectId:null});
      assert.equal(await open("Asha",shop.id),false);
      assert.equal(await access.history(guest,chat),null);
      await assert.rejects(access.beginTurn(guest,null,"memory","still here?"));
      assert.equal(((await features.feed(ravis))[0] as {member_name?:string}).member_name,"Asha Rao");
      assert.equal((await team.people(shop.id,false)).length,2);

      // Coming back is the same person with the same chats.
      await team.ask(asha.memberId,"7K4MQ2WX");
      assert.deepEqual(await team.invite(shop.id,owner.memberId,"asha@example.org"),{status:"joined"});
      await open("Asha",shop.id);
      assert.equal((await now("Asha")).memberId,guest.memberId);
      assert.ok(await access.history(guest,chat));
      assert.equal(await team.remove(shop.id,ravis.memberId!,ravis.memberId!),true,"anyone can leave");
      assert.equal((await now("Ravi")).projectId,null);

      // A new code stops the old one.
      await team.setCode(shop.id,owner.memberId,"CCCCCCCC");
      assert.ok("error" in await team.ask(ravi.memberId,"7K4MQ2WX"));
      await assert.rejects(async()=>team.ask(999999,"CCCCCCCC"),/Google account required/);
    }
  }finally{await pg.close();}
});
