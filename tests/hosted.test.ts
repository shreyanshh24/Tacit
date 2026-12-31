import assert from "node:assert/strict";
import {after,mock,test} from "node:test";
import {PGlite} from "@electric-sql/pglite";
import {openSqliteFixture} from "./sqliteFixture";
import {copyFull} from "../scripts/postgresCore";

const root=process.cwd();
const {db,close}=openSqliteFixture();
after(close);
db.exec(`
  INSERT INTO teams(id,name) VALUES(1,'A'),(2,'B');
  INSERT INTO members(id,team_id,name,email) VALUES(1,1,'Alex','alex@example.com'),(2,2,'Sam','sam@example.com');
  INSERT INTO google_accounts VALUES('one',1,1),('two',2,1);
  INSERT INTO projects(id,team_id,name,owner_member_id) VALUES(1,1,'Alpha',1),(2,2,'Beta',2);
  INSERT INTO agents(id,project_id,type,name,config,enabled) VALUES(1,1,'pr_quality','Q','{}',1);
`);
const comments:unknown[]=[],updates:unknown[]=[];
let head="abc",down=false,project=1;
mock.module("../lib/github",{namedExports:{
  qualityPR:async()=>({head:{sha:head}}),
  prComment:async(...args:unknown[])=>{if(down) throw Error("offline");comments.push(args);},
}});
mock.module("../lib/jira",{namedExports:{jiraComment:async(...args:unknown[])=>{if(down) throw Error("offline");updates.push(args);}}});
mock.module("../lib/githubAccount",{namedExports:{inProject:async(_p:number,_r:string,task:()=>unknown)=>task()}});
mock.module("../lib/projectRepository",{namedExports:{repositoryForProject:async()=>"acme/app"}});
mock.module("../lib/session",{namedExports:{getSession:async()=>({projectId:project})}});
const hostedEnv=(t:{after:(f:()=>void)=>void},env:Record<string,string>)=>{
  const old={...process.env};
  Object.assign(process.env,{TACIT_DB_MODE:"hosted",...env});
  t.after(()=>{for(const key of ["TACIT_DB_MODE",...Object.keys(env)]){if(old[key]===undefined) delete process.env[key];else process.env[key]=old[key];}});
};
function run(id:number,pending:object){
  db.prepare("INSERT INTO agent_runs(id,agent_id,status,log,result,github_repo) VALUES(?,1,'done','',?,'acme/app')").run(id,JSON.stringify({summary:"ok",pending}));
}

test("only listed people can create projects on a public site",async t=>{
  const {mayCreateProjects}=await import("../lib/hosted");
  assert.equal(mayCreateProjects("anyone@example.com"),true);
  hostedEnv(t,{TACIT_ALLOWED_EMAILS:"Boss@Example.com, two@example.com"});
  assert.equal(mayCreateProjects("boss@example.com"),true);
  assert.equal(mayCreateProjects("TWO@example.com"),true);
  for(const email of ["stranger@example.com","boss@example.com.evil.com","",null,undefined]) assert.equal(mayCreateProjects(email),false);
  process.env.TACIT_ALLOWED_EMAILS="";
  assert.equal(mayCreateProjects("boss@example.com"),false,"an empty list lets nobody create");
});

test("a cloud database always uses checked encryption",async t=>{
  const {connectionString,databaseSsl,hostedDatabaseUrl}=await import("../lib/hosted");
  const url=hostedDatabaseUrl({DATABASE_URL:"postgresql://u:p@db.neon.tech/tacit?sslmode=disable&channel_binding=require&options=x"});
  assert.deepEqual(databaseSsl(url),{rejectUnauthorized:true});
  assert.equal(connectionString(url),"postgresql://u:p@db.neon.tech/tacit?options=x");
  assert.equal(databaseSsl(new URL("postgresql://u:p@127.0.0.1/tacit")),undefined);
  for(const value of [undefined,"","not a url","https://example.com"]) assert.throws(()=>hostedDatabaseUrl({DATABASE_URL:value}));
  const {databaseMode,usingPostgres,primaryRanking}=await import("../lib/databaseMode");
  assert.equal(databaseMode(),"sqlite");
  hostedEnv(t,{DATABASE_URL:"postgresql://u:p@db.neon.tech/tacit"});
  assert.deepEqual([databaseMode(),usingPostgres(),primaryRanking()],["hosted",true,"exact"]);
  delete process.env.DATABASE_URL;
  assert.throws(databaseMode);
});

test("Jira tokens are sealed to one project, and older ones still open",async t=>{
  const {sealToken,openToken}=await import("../lib/secretBox");
  assert.equal(sealToken(1,"plain"),"plain");
  assert.equal(openToken(1,"plain"),"plain");
  assert.equal(openToken(1,null),null);
  hostedEnv(t,{TACIT_GITHUB_KEY:""});
  assert.throws(()=>sealToken(1,"secret"),/TACIT_GITHUB_KEY/);
  process.env.TACIT_GITHUB_KEY="ab".repeat(32);
  const saved=sealToken(1,"secret");
  assert.doesNotMatch(saved,/secret/);
  assert.notEqual(saved,sealToken(1,"secret"));
  assert.equal(openToken(1,saved),"secret");
  assert.throws(()=>openToken(2,saved));
  assert.throws(()=>openToken(1,saved.slice(0,-6)+"AAAAAA"));
  process.env.TACIT_GITHUB_KEY="cd".repeat(32);
  assert.throws(()=>openToken(1,saved));
});

test("the web API answers the same GitHub commands and refuses others",async t=>{
  const {githubRest}=await import("../lib/githubRest");
  const calls:{url:string;init:RequestInit}[]=[];
  t.mock.method(globalThis,"fetch",async(url:string,init:RequestInit)=>{
    calls.push({url,init});
    if(url.includes("/pulls?")) return Response.json([{number:4,title:"T",head:{ref:"b"},base:{ref:"main"},html_url:"u",user:{login:"me"}}]);
    if(url.includes("/branches?")) return Response.json(Array.from({length:url.endsWith("page=1")?100:1},(_,i)=>({name:"b"+i})));
    if(url.endsWith("/missing")) return new Response("",{status:404});
    return new Response("body");
  });
  const options={token:"t"};
  assert.deepEqual(JSON.parse(await githubRest(["pr","list","--repo","a/b","--state","open","--json","x"],options)),
    [{number:4,title:"T",headRefName:"b",baseRefName:"main",url:"u",author:{login:"me"}}]);
  assert.equal((await githubRest(["api","--paginate","repos/a/b/branches","-q",".[].name"],options)).split("\n").length,101);
  await githubRest(["pr","diff","4","--repo","a/b"],options);
  assert.equal((calls.at(-1)!.init.headers as Record<string,string>).Accept,"application/vnd.github.diff");
  await githubRest(["pr","comment","4","--repo","a/b","--body-file","-"],{token:"t",input:"hello"});
  assert.equal(calls.at(-1)!.url,"https://api.github.com/repos/a/b/issues/4/comments");
  assert.deepEqual(JSON.parse(String(calls.at(-1)!.init.body)),{body:"hello"});
  await githubRest(["api","-H","Accept: application/vnd.github.raw","repos/a/b/contents/docs/a.md?ref=main"],options);
  assert.equal((calls.at(-1)!.init.headers as Record<string,string>).Accept,"application/vnd.github.raw");
  assert.ok(calls.every(c=>c.init.redirect==="error" && c.url.startsWith("https://api.github.com/")));
  await assert.rejects(githubRest(["api","repos/a/b/missing"],options));
  for(const args of [["repo","clone","a/b"],["pr","merge","4","--repo","a/b"],["pr","diff","../../user","--repo","a/b"],["api","user"]])
    await assert.rejects(githubRest(args,options));
});

test("a waiting comment is posted once, only for its own project and pull request version",async()=>{
  const {POST}=await import("../app/api/agents/[id]/runs/[runId]/post/route");
  const post=async(id:number)=>{
    const response=await POST(new Request("http://localhost"),{params:Promise.resolve({id:"1",runId:String(id)})});
    return [response.status,await response.json()];
  };
  const refs=(id:number)=>db.prepare("SELECT pr_ref,jira_ref FROM agent_runs WHERE id=?").get(id);
  run(1,{kind:"github",pr:7,comment:"Looks fine",head:"abc"});
  project=2;
  assert.equal((await post(1))[0],404);
  project=1;
  head="changed";
  assert.match((await post(1))[1].error,/changed after this review/);
  head="abc";
  down=true;
  assert.equal((await post(1))[0],502);
  assert.deepEqual(refs(1),{pr_ref:null,jira_ref:null},"a failed post can be tried again");
  down=false;
  assert.deepEqual((await Promise.all([post(1),post(1)])).map(r=>r[0]).sort(),[200,409]);
  assert.deepEqual(comments,[[7,"Looks fine","acme/app"]]);
  assert.deepEqual(refs(1),{pr_ref:"7",jira_ref:null});
  run(2,{kind:"jira",items:[{key:"PAY-1",comment:"a"},{key:"PAY-2",comment:"b"}]});
  assert.equal((await post(2))[0],200);
  assert.equal((await post(2))[0],409);
  assert.deepEqual(updates.map(u=>(u as unknown[])[0]),["PAY-1","PAY-2"]);
  assert.equal((await post(99))[0],409);
});

test("both engines claim a post once and remember an unposted review",async()=>{
  const {sqliteOperations,postgresOperations}=await import("../lib/operationsStore");
  run(30,{kind:"github",pr:12,comment:"x"});
  const pg=new PGlite();
  try{
    await copyFull(db.name,pg);
    for(const store of [sqliteOperations(db),postgresOperations(pg,fn=>pg.transaction(fn))]){
      assert.equal(await store.reviewed(1,"acme/app","12"),true);
      assert.equal(await store.reviewed(1,"acme/app","1"),false);
      assert.equal(await store.claimPost(2,1,30,"pr_ref","12"),false);
      assert.equal(await store.claimPost(1,1,30,"pr_ref","12"),true);
      assert.equal(await store.claimPost(1,1,30,"pr_ref","12"),false);
      assert.equal(await store.releasePost(1,1,30),true);
      assert.equal(await store.claimPost(1,1,30,"jira_ref","A-1"),true);
    }
  }finally{await pg.close();}
});

test("cloud setup fills an empty database once and refuses a partial one",async()=>{
  const {setupHosted}=await import("../scripts/hosted-setup");
  const pg=new PGlite();
  const client={query:async(text:string,args?:unknown[])=>args?pg.query(text,args):{rows:(await pg.exec(text)).at(-1)?.rows ?? []}} as never;
  const here=process.cwd();
  process.chdir(root);
  try{
    assert.equal(await setupHosted(client,{vector:false}),"created");
    await pg.query("INSERT INTO tacit_full.teams(id,name) VALUES(1,'Kept')");
    assert.equal(await setupHosted(client,{vector:false}),"unchanged");
    assert.equal((await pg.query("SELECT name FROM tacit_full.teams")).rows.length,1);
    await pg.query("DROP TABLE tacit_full.project_invites");
    await assert.rejects(setupHosted(client,{vector:false}),/project_invites/);
  }finally{process.chdir(here);await pg.close();}
});
