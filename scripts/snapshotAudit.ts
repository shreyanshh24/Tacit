import type Database from "better-sqlite3";
import {fullMapping,sameValue} from "./postgresCore";

type Target=Parameters<typeof fullMapping>[1];
type Field={name:string;pk:number;type:string};
type Row=Record<string,unknown>;

// Caller owns both snapshots. This verifier never initializes the application,
// calls nextval(), prints field values, or replays a session or connector.
export async function auditSnapshot(source:Database.Database,pg:Target){
  if(!source.readonly || (await pg.query("SHOW transaction_read_only")).rows[0]?.transaction_read_only!=="on")
    throw Error("Read-only connections required");
  const mapping=await fullMapping(source,pg);
  mapping.unassigned_documents=mapping.documents;
  const issues:string[]=[];
  if(source.pragma("quick_check",{simple:true})!=="ok") issues.push("SQLite: integrity check failed");
  if((source.pragma("foreign_key_check") as unknown[]).length) issues.push("SQLite: foreign key violation");
  const keys=await pg.query(`SELECT t.relname AS name,pg_get_constraintdef(c.oid) AS definition
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid
    WHERE c.connamespace='tacit_full'::regnamespace AND c.contype='p'`);
  const tables=await pg.query("SELECT table_name FROM information_schema.tables WHERE table_schema='tacit_full' AND table_type='BASE TABLE'");
  if(tables.rows.some(t=>!Object.hasOwn(mapping,String(t.table_name)))) issues.push("PostgreSQL: unexpected table");
  let checked=0;
  for(const [table,fields] of Object.entries(mapping)){
    const unassigned=table==="unassigned_documents";
    const src=unassigned?"documents":table;
    const columns=source.pragma("table_info("+src+")") as Field[];
    const pk=columns.filter(c=>c.pk).sort((a,b)=>a.pk-b.pk);
    if(!pk.length) throw Error("Missing source primary key");
    const expected="PRIMARY KEY ("+pk.map(c=>c.name).join(", ")+")";
    if(keys.rows.find(k=>k.name===table)?.definition!==expected) issues.push(table+": primary key mismatch");
    const names=fields.split(",");
    const projection=fields.replace("embedding_text,embedding_blob",
      "CASE WHEN typeof(embedding)='text' THEN embedding END AS embedding_text,"+
      "CASE WHEN typeof(embedding)='blob' THEN embedding END AS embedding_blob,typeof(embedding) AS encoding");
    const filter=src==="documents"?" WHERE project_id IS "+(unassigned?"":"NOT ")+"NULL":"";
    const order=pk.map(c=>c.name).join(",");
    const pgOrder=pk.map(c=>c.name+(c.type==="TEXT"?' COLLATE "C"':"")).join(",");
    const local=source.prepare(`SELECT ${projection} FROM ${src}${filter} ORDER BY ${order}`).safeIntegers().iterate() as IterableIterator<Row>;
    let mismatch=false;
    // A cursor keeps memory bounded even for run logs and embedded documents.
    await pg.query(`DECLARE audit_rows NO SCROLL CURSOR FOR SELECT ${fields} FROM tacit_full.${table} ORDER BY ${pgOrder}`);
    for(;;){
      const {rows}=await pg.query("FETCH FORWARD 128 FROM audit_rows");
      for(const row of rows){
        const item=local.next();
        if(item.done || (src==="documents" && !["blob","text","null"].includes(String(item.value.encoding))) ||
          !names.every(name=>sameValue(item.value[name],row[name]))) mismatch=true;
        checked++;
      }
      if(rows.length<128) break;
    }
    await pg.query("CLOSE audit_rows");
    if(!local.next().done || mismatch) issues.push(table+": data mismatch");
    local.return?.();
    if(!unassigned && names.includes("id")){
      const high=source.prepare(`SELECT max(coalesce((SELECT seq FROM sqlite_sequence WHERE name=?),0),
        coalesce(max(id),0)) FROM ${table}`).safeIntegers().pluck().get(table) as bigint;
      const [seq]=(await pg.query(`SELECT last_value,is_called FROM tacit_full.${table}_id_seq`)).rows;
      const issued=BigInt(String(seq.last_value))-(seq.is_called?BigInt(0):BigInt(1));
      if(issued<high) issues.push(table+": sequence behind");
      if(issued>high) issues.push(table+": sequence ahead");
    }
  }
  return {tables:Object.keys(mapping).length,checked,issues};
}
