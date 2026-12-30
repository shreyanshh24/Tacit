import {id,type PgExecutor} from "../lib/database";

// Caller supplies a single checked-out connection, never a pool.
export async function readSnapshot(client:PgExecutor){
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",[]);
  try{
    const projects=(await client.query("SELECT id FROM tacit_full.projects ORDER BY id",[])).rows.map(r=>id(r.id));
    const {rows}=await client.query(`SELECT id,project_id,embedding_blob,embedding_text,
      quarantined_at IS NOT NULL AS quarantined,superseded_at IS NOT NULL AS superseded,
      source_deleted_at IS NOT NULL AS deleted FROM tacit_full.documents ORDER BY id`,[]);
    return {projects,rows};
  }finally{
    await client.query("ROLLBACK",[]);
  }
}

export function checkTarget(port:number,database:string){
  if(!Number.isInteger(port)||port<1024||port>65535||port===55432||port===55433||database!=="tacit_rehearsal")
    throw Error("Expected a disposable PostgreSQL target");
}

type Hit={id:number;score:number};
export function verifyRanking(reference:Hit[],actual:Hit[],calls:number){
  if(calls!==1) throw Error("Unexpected fallback during exact retrieval");
  if(reference.length!==actual.length) throw Error("Result count changed");
  let worst=0;
  for(const [i,hit] of reference.entries()){
    if(hit.id!==actual[i].id) throw Error("Document ranking changed");
    const delta=Math.abs(hit.score-actual[i].score);
    if(!Number.isFinite(delta)||delta>1e-5) throw Error("Cosine score outside tolerance");
    worst=Math.max(worst,delta);
  }
  return worst;
}
