import {execFileSync,spawn,spawnSync} from "node:child_process";
import {existsSync,mkdirSync,writeFileSync,readFileSync} from "node:fs";
import {randomBytes} from "node:crypto";
import {resolve} from "node:path";
import {Client} from "pg";
import {createRequire} from "node:module";

const cli=process.platform==="win32"?["wsl.exe","-d","Ubuntu","-u","root","--","docker"]:["docker"];
const vector=existsSync(".tacit-local/vector");
if(vector && readFileSync(".tacit-local/vector","utf8").trim()!=="exact") throw Error("Invalid pgvector marker");
const compose=[...cli.slice(1),"compose","--env-file","/dev/null","-f",vector?"compose.vector.yaml":"compose.primary.yaml"];
const action=process.argv[2];
const active=existsSync(".tacit-local/primary");
const serve=action==="dev"||action==="start";
const worker=action==="worker";
if(action==="init"){
  if(active) throw Error("Already promoted");
  mkdirSync(".tacit-local",{recursive:true,mode:0o700});
  if(!existsSync(".tacit-local/admin")) writeFileSync(".tacit-local/admin",randomBytes(32).toString("hex"),{flag:"wx",mode:0o600});
}else if(!serve && !worker && action!=="up" && action!=="stop") throw Error("Unknown primary action");
if(action==="stop"){
  execFileSync(cli[0],[...compose,"stop","postgres"],{stdio:"inherit"});
  process.exit(0);
}
let keep;
if(active || (!serve && !worker)){
  if(!existsSync(".tacit-local/admin")) throw Error("Missing primary administrator file");
  execFileSync(cli[0],[...compose,"up","-d","--wait","postgres"],{stdio:"inherit"});
  if(active){
    const client=new Client({host:"127.0.0.1",port:55433,database:"tacit",user:"tacit_app",
      password:readFileSync(".tacit-local/app","utf8").trim(),connectionTimeoutMillis:5000});
    try{
      await client.connect();
      await client.query("SELECT 1 FROM tacit_full.projects LIMIT 1");
      if(vector) await client.query("SELECT embedding <=> embedding FROM tacit_full.document_vectors LIMIT 1");
      const {rows:[team]}=await client.query("SELECT to_regclass('tacit_full.project_access') AS ready");
      if(!team.ready){
        if(action!=="up") throw Error("Your database needs one update for team access. Run: npm run pg:team");
        console.log("Your database needs one update for team access. Run: npm run pg:team");
      }
      console.log("Local PostgreSQL primary ready");
    }finally{await client.end();}
  }
  if(process.platform==="win32") keep=spawn(cli[0],[...compose,"wait","postgres"],{stdio:"inherit"});
}
if(worker){
  try{
    const require=createRequire(import.meta.url);
    require("@next/env").loadEnvConfig(process.cwd(),process.env.NODE_ENV!=="production");
    await require("./agent-worker.ts").runWorker();
  }finally{keep?.kill();}
}else if(serve){
  try{
    const next=resolve("node_modules/next/dist/bin/next");
    const result=spawnSync(process.execPath,[next,...process.argv.slice(2)],{stdio:"inherit"});
    process.exitCode=result.status??1;
  }finally{keep?.kill();}
}
