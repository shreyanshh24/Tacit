import {execFileSync,spawn} from "node:child_process";
import {createHash,randomBytes} from "node:crypto";
import {readFileSync} from "node:fs";
import {setTimeout as wait} from "node:timers/promises";
import {Client} from "pg";
import {seed} from "./browserSeed.mjs";

const cli=process.platform==="win32"?["wsl.exe","-d","Ubuntu","-u","root","--","docker"]:["docker"];
const docker=(args,options={})=>execFileSync(cli[0],[...cli.slice(1),...args],{encoding:"utf8",...options}).trim();
const secret=()=>randomBytes(32).toString("hex");

export async function startPostgres(token,initialize,{vector=false}={}){
  const password=secret(),app=secret();
  const env={...process.env,POSTGRES_PASSWORD:password,WSLENV:[process.env.WSLENV,"POSTGRES_PASSWORD/u"].filter(Boolean).join(":")};
  const id=docker(["run","--rm","-d","--tmpfs","/var/lib/postgresql/data","-p","127.0.0.1::5432",
    "-e","POSTGRES_PASSWORD","-e","POSTGRES_DB=tacit_rehearsal",vector?"pgvector/pgvector:pg17":"postgres:17-alpine"],{env});
  if(!/^[a-f0-9]{64}$/.test(id)) throw Error("Unexpected Docker container ID");
  const keep=spawn(cli[0],[...cli.slice(1),"wait",id],{stdio:"ignore"});
  let admin;
  async function stop(){
    try{await admin?.end();}finally{
      try{docker(["stop","-t","3",id]);}finally{keep.kill();}
    }
  }
  try{
    const port=Number(docker(["port",id,"5432/tcp"]).split(":").at(-1));
    if(!Number.isInteger(port)||port<1024||port===55432) throw Error("Expected isolated port");
    for(let i=0;i<60;i++){
      admin=new Client({host:"127.0.0.1",port,database:"tacit_rehearsal",user:"postgres",password,connectionTimeoutMillis:1500});
      try{await admin.connect();break;}catch(error){
        await admin.end().catch(()=>{});
        if(i===59) throw error;
        await wait(500);
      }
    }
    if(initialize){
      await initialize(admin);
      await admin.query("BEGIN");
    }else{
      await admin.query("BEGIN");
      await admin.query(readFileSync("scripts/postgres-core.sql","utf8").replaceAll("tacit_core","tacit_full"));
      await admin.query(readFileSync("scripts/postgres-full.sql","utf8"));
      await admin.query(readFileSync("scripts/postgres-queue.sql","utf8"));
      await admin.query(readFileSync("scripts/postgres-queue-controls.sql","utf8"));
      await admin.query(readFileSync("scripts/postgres-team.sql","utf8"));
      if(vector){
        await admin.query("SET LOCAL search_path TO tacit_full,public,pg_catalog");
        await admin.query(readFileSync("scripts/postgres-vector.sql","utf8"));
        await admin.query(readFileSync("scripts/postgres-vector-sync.sql","utf8"));
      }
      await seed((sql,args)=>{
        let index=0;
        return admin.query(sql.replaceAll("?",()=>"$"+(++index)),args);
      },token);
      for(const table of ["teams","members","projects","agents","agent_runs","chat_conversations"]){
        await admin.query("SELECT setval('tacit_full."+table+"_id_seq',max(id)) FROM tacit_full."+table);
      }
    }
    await admin.query("CREATE ROLE tacit_app LOGIN PASSWORD '"+app+"'");
    await admin.query(`GRANT USAGE ON SCHEMA tacit_full TO tacit_app;
      GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA tacit_full TO tacit_app;
      GRANT USAGE ON ALL SEQUENCES IN SCHEMA tacit_full TO tacit_app;
      COMMIT`);
    if(vector) await admin.query("GRANT CREATE ON SCHEMA tacit_full TO tacit_app");
    console.log("Standalone PostgreSQL ready. Disposable database, application role tacit_app.");
    return {stop,config:{TACIT_DB_MODE:"postgres-rehearsal",TACIT_REHEARSAL_PORT:String(port),TACIT_REHEARSAL_PASSWORD:app},
      async siblingSession(){
        const raw=secret();
        await admin.query("INSERT INTO tacit_full.auth_sessions VALUES($1,1,2,$2)",
          [createHash("sha256").update(raw).digest("hex"),Date.now()+3600000]);
        return raw;
      },
      async pauseRepositoryLookup(work){
        await admin.query("BEGIN");
        try{
          await admin.query("LOCK TABLE tacit_full.github_projects IN ACCESS EXCLUSIVE MODE");
          await work(admin);
        }finally{await admin.query("ROLLBACK");}
      },
      async compare(work){
        await admin.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        try{return await work(admin);}finally{await admin.query("ROLLBACK");}
      },
      async interrupt(pid){
        const {rowCount}=await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid=$1 AND usename='tacit_app' AND datname=current_database()",[pid]);
        if(rowCount!==1) throw Error("Missing test connection");
      },
      async outage(work){
        // PostgreSQL requires this command to come from another database.
        const control=new Client({host:"127.0.0.1",port,database:"postgres",user:"postgres",password});
        await control.connect();
        try{
          await control.query("ALTER DATABASE tacit_rehearsal ALLOW_CONNECTIONS false");
          try{
            await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename='tacit_app' AND datname=current_database()");
            await wait(200);
            await work();
          }finally{await control.query("ALTER DATABASE tacit_rehearsal ALLOW_CONNECTIONS true");}
        }finally{await control.end();}
      },
      async restore(){
        const start=performance.now();
        const archive="/tmp/tacit.dump";
        docker(["exec",id,"pg_dump","-U","postgres","-Fc","-f",archive,"tacit_rehearsal"]);
        await admin.query("CREATE DATABASE tacit_restored");
        docker(["exec",id,"pg_restore","-U","postgres","--exit-on-error","-d","tacit_restored",archive]);
        const restored=new Client({host:"127.0.0.1",port,database:"tacit_restored",user:"tacit_app",password:app});
        await restored.connect();
        try{
          const tables="SELECT tablename FROM pg_tables WHERE schemaname='tacit_full' ORDER BY tablename";
          const {rows}=await admin.query(tables);
          if(!rows.length || JSON.stringify(rows)!==JSON.stringify((await restored.query(tables)).rows)) throw Error("Table mismatch");
          for(const {tablename} of rows){
            if(!/^[a-z_]+$/.test(tablename)) throw Error("Unexpected table");
            const query="SELECT to_jsonb(t)::text AS payload FROM tacit_full."+tablename+" t ORDER BY 1";
            if(JSON.stringify((await admin.query(query)).rows)!==JSON.stringify((await restored.query(query)).rows))
              throw Error("Restored data differs in "+tablename);
          }
          const seq="SELECT sequencename,last_value FROM pg_sequences WHERE schemaname='tacit_full' ORDER BY sequencename";
          if(JSON.stringify((await admin.query(seq)).rows)!==JSON.stringify((await restored.query(seq)).rows)) throw Error("Sequence mismatch");
          const before=await admin.query("SELECT max(id) AS high FROM tacit_full.chat_conversations");
          const inserted=await restored.query("INSERT INTO tacit_full.chat_conversations(project_id,member_id,title) VALUES(1,1,'Recovered') RETURNING id");
          if(Number(inserted.rows[0].id)<=Number(before.rows[0].high)) throw Error("Restored ID reused");
          console.log("Compared",rows.length,"tables and sequences. Backup, restore and verification took",Math.round(performance.now()-start),"ms");
        }finally{await restored.end();}
      },
      async verify(){
        const {rows}=await admin.query("SELECT id FROM tacit_full.projects WHERE created_at IS NOT NULL AND name='Alpha workspace' AND team_id=1 AND owner_member_id=1");
        if(rows.length!==1 || Number(rows[0].id)<=2) throw Error("Browser write missing from PostgreSQL");
        const runs=await admin.query("SELECT id FROM tacit_full.agent_runs WHERE agent_id=1 AND status='failed' AND finished_at IS NOT NULL AND log LIKE '%No GitHub repository assigned%'");
        if(runs.rows.length!==1) throw Error("Expected one guarded agent failure with saved logs");
        const probe=await admin.query("SELECT status FROM tacit_full.agent_runs WHERE agent_id=2");
        if(probe.rowCount!==3||probe.rows.filter(r=>r.status==="failed").length!==2||
          !probe.rows.some(r=>r.status==="cancelled")) throw Error("Missing queue control probes");
        console.log("Confirmed browser-created project and agent failure log in PostgreSQL after server shutdown.");
      }};
  }catch(error){await stop();throw error;}
}
