import assert from "node:assert/strict";
import {readdirSync,readFileSync,statSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import {accepted,isAdmin,mayOpen} from "../lib/access";
import {alertAdmin} from "../lib/alertEmail";
import {rules as accessRules,type Gate} from "../lib/accessStore";
import {syncOperations} from "../lib/operationDriver";

function store(){
  const db=new Database(":memory:");
  db.exec(`CREATE TABLE teams(id INTEGER PRIMARY KEY,name TEXT,created_at TEXT);
    CREATE TABLE members(id INTEGER PRIMARY KEY,team_id INTEGER,name TEXT,email TEXT,role TEXT,created_at TEXT);
    CREATE TABLE google_accounts(subject TEXT,member_id INTEGER);
    CREATE TABLE guest_members(member_id INTEGER,account_id INTEGER,team_id INTEGER);
    CREATE TABLE project_access(project_id INTEGER,member_id INTEGER,joined_at TEXT,PRIMARY KEY(project_id,member_id));
    CREATE TABLE projects(id INTEGER PRIMARY KEY,team_id INTEGER,name TEXT,owner_member_id INTEGER,created_at TEXT);
    CREATE TABLE agents(id INTEGER PRIMARY KEY,project_id INTEGER,type TEXT,name TEXT,config TEXT,enabled INTEGER,created_at TEXT);
    CREATE TABLE agent_runs(id INTEGER PRIMARY KEY,agent_id INTEGER,status TEXT,trigger TEXT,input TEXT,started_at TEXT,finished_at TEXT,log TEXT,result TEXT);
    ${readFileSync("scripts/postgres-access.sql","utf8").replaceAll("tacit_full.","")}
    INSERT INTO teams(id,name) VALUES(1,'Lead'),(2,'Eng'),(3,'Other');
    INSERT INTO members(id,team_id,name,email) VALUES(1,1,'Lead','Lead@Example.com'),(2,2,'Eng','eng@example.com'),(3,1,'Eng','eng@example.com'),(4,3,'Other','other@example.com');
    INSERT INTO google_accounts VALUES('a',1),('b',2),('d',4);
    INSERT INTO guest_members VALUES(3,2,1);
    INSERT INTO projects(id,team_id,name,owner_member_id) VALUES(1,1,'Checkout',1);`);
  return {db,rules:accessRules(syncOperations(db))};
}
function hostedEnv(t:{after(f:()=>void):void},env:Record<string,string>){
  const all={TACIT_DB_MODE:"hosted",TACIT_ADMIN_EMAILS:"",...env},old={...process.env};
  Object.assign(process.env,all);
  t.after(()=>{for(const key of Object.keys(all)) if(old[key]===undefined) delete process.env[key]; else process.env[key]=old[key];});
}

test("a team follows its owner, and never needs the admin",t=>{
  hostedEnv(t,{});
  const {rules}=store();
  assert.equal(mayOpen(rules.gate(1,1)!),false,"nobody was accepted yet");
  assert.equal(rules.request("lead@example.com","Lead","Checkout team"),"new");
  assert.equal(mayOpen(rules.gate(1,1)!),false,"asking is not access");
  rules.decide("lead@example.com","accepted");
  assert.equal(mayOpen(rules.gate(1,1)!),true);
  const engineer=rules.gate(3,1)!;
  assert.deepEqual([engineer.status,engineer.accountId,mayOpen(engineer)],["none",2,true]);
  rules.decide("lead@example.com","removed");
  assert.equal(mayOpen(rules.gate(3,1)!),false,"removing the owner closes the project");
  rules.decide("lead@example.com","accepted");
  rules.add("eng@example.com"); rules.decide("eng@example.com","removed");
  assert.equal(mayOpen(rules.gate(3,1)!),false,"a removed person cannot use someone else's project");
});

test("only accepted people open the sample, and only the settings name an admin",t=>{
  hostedEnv(t,{TACIT_ADMIN_EMAILS:"Boss@Example.com, two@example.com"});
  const gate=(patch:Partial<Gate>):Gate=>({accountId:1,email:"x@example.com",status:"none",sample:true,owner:"",ownerStatus:"none",...patch});
  for(const status of ["none","pending","declined","removed"] as const) assert.equal(mayOpen(gate({status})),false);
  assert.equal(mayOpen(gate({status:"accepted"})),true);
  assert.equal(mayOpen(gate({email:"boss@example.com",status:"removed"})),true);
  for(const email of ["boss@example.com.evil.com","",null,undefined]) assert.equal(isAdmin(email),false);
  process.env.TACIT_ADMIN_EMAILS="";
  assert.equal(accepted("boss@example.com","none"),false,"no admin is set, so nobody is one");
});

test("asking twice never reopens an answer",()=>{
  const {rules}=store();
  rules.request("other@example.com","Other","First");
  assert.equal(rules.request("other@example.com","Other","Better words"),"known");
  assert.equal(rules.people()[0].reason,"Better words");
  rules.decide("other@example.com","declined");
  assert.equal(rules.request("other@example.com","Other","Please"),"known");
  assert.deepEqual(rules.people().map(p=>[p.status,p.reason]),[["declined","Better words"]]);
  assert.equal(rules.decide("nobody@example.com","accepted"),false);
});

test("daily AI use stops exactly at the limit, per person",()=>{
  const {rules}=store();
  assert.deepEqual([rules.spend(1,4,6),rules.spend(1,2,6),rules.spend(1,1,6)],[true,true,false]);
  assert.equal(rules.spend(2,1,6),true);
  assert.equal(rules.spend(4,9,6),false,"one large job cannot pass an empty allowance");
});

test("project limits count only their own projects",()=>{
  const {rules}=store();
  rules.add("lead@example.com");
  rules.limit("lead@example.com",1);
  assert.deepEqual(rules.mayAddProject("lead@example.com",1),{room:false,limit:1});
  rules.limit("lead@example.com",2);
  assert.equal(rules.mayAddProject("lead@example.com",1).room,true);
});

test("the sample is made once and stays shut until it is complete",()=>{
  const {rules,db}=store();
  const {project,ready}=rules.prepareSample("Sample");
  assert.equal(ready,false);
  assert.deepEqual([rules.sample(),rules.enterSample(4)],[undefined,undefined]);
  assert.equal(rules.prepareSample("Sample").project,project);
  rules.finishSample(project,[{name:"PR Quality",config:{},result:{},finishedAt:"2024-01-01 00:00:00"}]);
  assert.equal(rules.enterSample(4),project);
  assert.equal(rules.enterSample(4),project);
  assert.equal(db.prepare("SELECT count(*) n FROM project_access").pluck().get(),1);
  const guest=db.prepare("SELECT member_id FROM project_access").pluck().get() as number;
  assert.deepEqual([rules.gate(guest,project)!.sample,rules.gate(guest,project)!.accountId],[true,4]);
});

// The sample is refused unless a route asks for it, so this list is the whole of what it allows.
test("only reading and Chat can reach the sample",()=>{
  const found:string[]=[];
  (function walk(dir:string){
    for(const name of readdirSync(dir)){
      const path=join(dir,name);
      if(statSync(path).isDirectory()){walk(path);continue;}
      const text=readFileSync(path,"utf8");
      for(const hit of text.matchAll(/sample:\s*true/g)){
        const before=[...text.slice(0,hit.index).matchAll(/function (\w+)/g)].pop()![1];
        found.push(path.replaceAll("\\","/").replace("app/api/","").replace("/route.ts","")+" "+before);
      }
    }
  })("app/api");
  const writes=found.filter(f=>!f.endsWith(" GET")).sort();
  assert.deepEqual(writes,["chat POST","conversations activeProject","session POST","session POST"]);
});

test("the admin email is plain text, and a failure never reaches the visitor",async t=>{
  hostedEnv(t,{RESEND_API_KEY:"",TACIT_ORIGIN:"https://tacit.example"});
  const from={kind:"access" as const,email:"a@example.com",name:"A <b>",text:"<img src=x>"};
  const calls:RequestInit[]=[];
  const send=(async(_:unknown,init:RequestInit)=>{calls.push(init);return new Response("{}");}) as typeof fetch;
  assert.equal(await alertAdmin(from,send),false);
  Object.assign(process.env,{RESEND_API_KEY:"key",TACIT_ADMIN_EMAILS:"boss@example.com,two@example.com"});
  assert.equal(await alertAdmin(from,send),true);
  assert.equal(await alertAdmin({...from,kind:"question"},send),true);
  const [access,question]=calls.map(c=>JSON.parse(String(c.body)));
  assert.deepEqual([access.to,access.html,question.reply_to],[["boss@example.com"],undefined,"a@example.com"]);
  assert.match(access.text,/https:\/\/tacit\.example\/admin/);
  assert.match(question.subject,/asked a question/);
  t.mock.method(console,"warn",()=>{});
  assert.equal(await alertAdmin(from,(async()=>new Response("",{status:422})) as typeof fetch),false);
  assert.equal(await alertAdmin(from,(async()=>{throw Error("offline");}) as typeof fetch),false);
});

test("a question waits for the admin and gives no access",()=>{
  const {rules}=store();
  assert.equal(rules.askQuestion("Other","other@example.com","Is it free?"),true);
  rules.request("lead@example.com","Lead","Checkout");
  assert.equal(rules.waiting(),2);
  assert.equal(rules.gate(4,null)!.status,"none");
  const [question]=rules.questions();
  assert.equal(question.message,"Is it free?");
  assert.deepEqual([rules.answered(question.id),rules.answered(question.id),rules.questions().length,rules.waiting()],[true,false,0,1]);
});

test("Chat still knows who asked after the response is sent",async()=>{
  const {askingAs,usageSession}=await import("../lib/aiUsage");
  const session={teamId:1,memberId:2,projectId:3};
  // Next.js refuses cookies by then, so nothing outside this scope is known.
  assert.equal(await usageSession(),null);
  const later=askingAs(session,async()=>{await new Promise(r=>setTimeout(r,5));return usageSession();});
  assert.deepEqual(await later,session);
});
