import {workspaceDb,liveDb,featureDb,operationsDb,decisionDb,memoryDb} from "../lib/workspaceDb";
import {primaryPool,pinned} from "../lib/postgresPrimary";
import {databaseMode} from "../lib/databaseMode";
import {requireProjectId} from "../lib/projectScope";
import {randomBytes} from "node:crypto";

async function check(){
  if(databaseMode()!=="postgres") throw Error("Primary not enabled");
  const pool=primaryPool();
  try{
    const {rows:[role]}=await pool.query(`SELECT current_database() AS db,current_user AS username,rolsuper,rolcreatedb,rolcreaterole,
      has_schema_privilege(current_user,'tacit_full','CREATE') AS ddl
      FROM pg_roles WHERE rolname=current_user`);
    if(role.db!=="tacit" || role.username!=="tacit_app" || role.rolsuper || role.rolcreatedb || role.rolcreaterole || role.ddl)
      throw Error("Unexpected role");
    const teams=await featureDb().teams();
    const store=workspaceDb();
    let projects=0,conversations=0,agents=0;
    for(const team of teams){
      const members=await featureDb().members(team.id);
      for(const project of await store.projects(team.id)){
        projects++;
        const pid=requireProjectId(project.id);
        await decisionDb().history(pid);
        await memoryDb().captures(pid);
        agents+=(await operationsDb().agents(pid)).length;
        if(members.length) conversations+=(await store.conversations({teamId:team.id,projectId:pid,memberId:members[0].id})).length;
      }
    }
    const probe=randomBytes(32).toString("hex");
    const rollback=new Error("intentional rollback");
    try{
      await pinned(pool)(async client=>{
        const result=await client.query("INSERT INTO tacit_full.login_challenges(browser_hash,nonce,expires_at) VALUES($1,'probe',0) RETURNING expires_at",[probe]);
        if(result.rows.length!==1) throw Error("Write failed");
        throw rollback;
      });
    }catch(error){if(error!==rollback) throw error;}
    if(await liveDb().challenge(probe,-1)) throw Error("Rollback failed");
    console.log("PostgreSQL primary verified",{database:role.db,role:role.username,teams:teams.length,projects,conversations,agents,rollback:true});
  }finally{await pool.end();}
}
check().catch(()=>{console.error("Primary check failed. Check the local service and promotion marker.");process.exitCode=1;});
