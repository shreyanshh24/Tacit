import {openVerificationPool} from "../lib/workspaceDb";
import {compareStores} from "./compareStores";

async function verify(){
  const pool=openVerificationPool();
  try{await compareStores("data/tacit.db",pool);}finally{await pool.end();}
}

verify().catch(()=>{
  console.error("Database comparison failed. Check Docker, credentials and tacit_full snapshot freshness.");
  process.exitCode=1;
});
