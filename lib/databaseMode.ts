import {existsSync,readFileSync} from "node:fs";
import {hosted,hostedDatabaseUrl} from "./hosted";

// The marker is local to this installation. Empty checkouts and temporary
// test workspaces still default to SQLite. Fail closed on a partial cutover.
export function databaseMode(){
  const mode=process.env.TACIT_DB_MODE;
  if(hosted()){
    if(existsSync(".tacit-local/primary")) throw Error("Hosted mode conflicts with the local database");
    hostedDatabaseUrl();
    return "hosted";
  }
  if(existsSync(".tacit-local/primary")){
    if(readFileSync(".tacit-local/primary","utf8").trim()!=="postgres" || (mode && mode!=="postgres"))
      throw Error("TACIT_DB_MODE conflicts with promoted database");
    return "postgres";
  }
  if(existsSync(".tacit-local/app") || mode==="postgres") throw Error("TACIT_DB_MODE requires completed promotion");
  return mode??"sqlite";
}

export function usingPostgres(){
  const mode=databaseMode();
  return mode==="postgres" || mode==="postgres-rehearsal" || mode==="hosted";
}

export function vectorRanking(marker:string|undefined,override:string|undefined){
  if(marker!==undefined && marker!=="exact") throw Error("Invalid pgvector promotion marker");
  return override==="node"?"node":override==="exact"||marker==="exact"?"exact":"node";
}

export function primaryRanking(){
  // Hosted setup always installs exact vector search.
  if(hosted()) return vectorRanking("exact",process.env.TACIT_VECTOR_SEARCH);
  const marker=databaseMode()==="postgres" && existsSync(".tacit-local/vector")
    ?readFileSync(".tacit-local/vector","utf8").trim():undefined;
  return vectorRanking(marker,process.env.TACIT_VECTOR_SEARCH);
}
