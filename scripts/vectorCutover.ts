import {isDeepStrictEqual} from "node:util";
import type {Client} from "pg";

type Manifest=Record<string,string[]>;
export function verifyManifest(source:Manifest,copy:Manifest){
  if(!Object.keys(source).length || !isDeepStrictEqual(source,copy)) throw Error("Database snapshot mismatch");
}

export async function manifest(client:Client,withVectors=false){
  const result:Manifest={};
  const {rows}=await client.query("SELECT relname,relkind FROM pg_class WHERE relnamespace='tacit_full'::regnamespace AND relkind IN ('r','S') ORDER BY relname");
  for(const {relname,relkind} of rows){
    if(!/^[a-z_][a-z0-9_]*$/.test(relname)) throw Error("Unexpected relation");
    if(withVectors && relname==="document_vectors") continue;
    const fields=relkind==="S"?"last_value,is_called":"*";
    const data=await client.query("SELECT to_jsonb(t)::text AS value FROM (SELECT "+fields+" FROM tacit_full."+relname+") t");
    result[relname]=data.rows.map(r=>String(r.value)).sort();
  }
  return result;
}
