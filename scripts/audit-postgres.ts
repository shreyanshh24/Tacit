import Database from "better-sqlite3";
import {openVerificationPool} from "../lib/workspaceDb";
import {auditSnapshot} from "./snapshotAudit";

async function main(){
  const pool=openVerificationPool();
  const db=new Database("data/tacit.db",{readonly:true,fileMustExist:true});
  try{
    db.exec("BEGIN");
    const client=await pool.connect();
    try{
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const result=await auditSnapshot(db,client);
      console.log("Snapshot audit",result);
      if(result.issues.includes("login_challenges: data mismatch")){
        const now=Date.now();
        const sqlite=db.prepare("SELECT count(*) AS total,count(CASE WHEN expires_at>? THEN 1 END) AS active FROM login_challenges").get(now);
        const postgres=(await client.query("SELECT count(*) AS total,count(CASE WHEN expires_at>$1 THEN 1 END) AS active FROM tacit_full.login_challenges",[now])).rows[0];
        console.log("Login challenges",{sqlite,postgres});
      }
      if(result.issues.length) process.exitCode=1;
    }finally{
      try{await client.query("ROLLBACK");}finally{client.release();}
    }
  }finally{
    db.close();
    await pool.end();
  }
}
main().catch(()=>{
  console.error("Audit incomplete. Check local PostgreSQL, schema mapping and permissions.");
  process.exitCode=1;
});
