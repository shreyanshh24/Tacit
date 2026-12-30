import Database from "better-sqlite3";
import {createHash} from "node:crypto";
import {mkdirSync,createReadStream,writeFileSync,constants,copyFileSync} from "node:fs";
import {join} from "node:path";
import {isDeepStrictEqual} from "node:util";
import {upgradeDependencyKey} from "./cutoverSnapshot";

export async function checksum(file:string){
  const hash=createHash("sha256");
  for await(const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

function verify(source:Database.Database,copy:Database.Database){
  if(copy.pragma("integrity_check",{simple:true})!=="ok" ||
    (copy.pragma("foreign_key_check") as unknown[]).length) throw Error("Backup integrity failure");
  const schema="SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name";
  const entries=source.prepare(schema).all() as {type:string;name:string}[];
  if(!isDeepStrictEqual(entries,copy.prepare(schema).all())) throw Error("Schema mismatch");
  // SQLite online backup preserves B-tree ordering. Include sqlite_sequence,
  // all archived records and binary embeddings without printing any values.
  for(const {type,name} of entries){
    if(type!=="table") continue;
    const sql='SELECT * FROM "'+name.replaceAll('"','""')+'" NOT INDEXED';
    const rows=copy.prepare(sql).safeIntegers().raw().iterate();
    for(const row of source.prepare(sql).safeIntegers().raw().iterate()){
      if(!isDeepStrictEqual(row,rows.next().value)) throw Error("Backup row mismatch");
    }
    if(!rows.next().done) throw Error("Additional backup row");
  }
}

// Call with app writers stopped. The promotion command also checks source drift before activation.
export async function verifiedCopy(file:string,directory:string){
  mkdirSync(directory,{mode:0o700});
  const backup=join(directory,"tacit.db"),restore=join(directory,"import.db");
  const source=new Database(file,{readonly:true,fileMustExist:true});
  try{
    await source.backup(backup);
    const digest=await checksum(backup);
    copyFileSync(backup,restore,constants.COPYFILE_EXCL);
    if(await checksum(restore)!==digest) throw Error("Backup checksum mismatch");
    const clone=new Database(restore,{fileMustExist:true});
    try{
      verify(source,clone);
      writeFileSync(backup+".sha256",digest+"  tacit.db\n",{flag:"wx",mode:0o600});
      clone.transaction(()=>{
        upgradeDependencyKey(clone);
        clone.exec("DELETE FROM auth_sessions; DELETE FROM github_attempts; DELETE FROM login_challenges;");
      })();
    }finally{clone.close();}
    return {backup,restore,digest};
  }finally{source.close();}
}
