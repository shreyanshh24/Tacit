import Database from "better-sqlite3";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

// Only a fresh private directory can be a destination. No application startup
// migrations, WAL checkpoints or writes run against the developer's database.
export async function withSnapshot<T>(sourcePath:string,work:(dir:string)=>Promise<T>){
  const dir=mkdtempSync(join(tmpdir(),"tacit-browser-cutover-"));
  try{
    const file=join(dir,"baseline.db");
    const source=new Database(sourcePath,{readonly:true,fileMustExist:true});
    try{
      await source.backup(file);
    }finally{source.close();}
    const copy=new Database(file,{fileMustExist:true});
    try{
      copy.pragma("secure_delete=ON");
      copy.transaction(()=>{
        upgradeDependencyKey(copy);
        copy.exec(`DELETE FROM auth_sessions;
          DELETE FROM login_challenges;
          DELETE FROM github_attempts;
          UPDATE projects SET jira_token=NULL WHERE jira_token IS NOT NULL;
          UPDATE github_accounts SET encrypted='';`);
      })();
      if(copy.pragma("integrity_check",{simple:true})!=="ok" ||
         (copy.pragma("foreign_key_check") as unknown[]).length) throw Error("Invalid snapshot");
    }finally{copy.close();}
    return await work(dir);
  }finally{rmSync(dir,{recursive:true,force:true,maxRetries:5});}
}

// Older workspaces predate support for multiple ticket paths. Widen only
// this known key in the private copy. Preserve all five fields and FKs.
export function upgradeDependencyKey(db:Database.Database){
  const fields=db.pragma("table_info(assumption_dependencies)") as {name:string;pk:number}[];
  const key=fields.filter(f=>f.pk).sort((a,b)=>a.pk-b.pk).map(f=>f.name).join(",");
  const old="project_id,assumption_id,decision_id";
  if(key===old+",ticket") return;
  if(key!==old || fields.map(f=>f.name).join(",")!==old+",ticket,via" ||
     db.prepare("SELECT 1 FROM sqlite_master WHERE tbl_name='assumption_dependencies' AND type IN ('index','trigger') AND sql IS NOT NULL").get())
    throw Error("Unsupported dependency schema");
  db.exec(`CREATE TABLE cutover_dependencies (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    assumption_id INTEGER NOT NULL REFERENCES assumptions(id) ON DELETE CASCADE,
    decision_id INTEGER NOT NULL REFERENCES decisions(id) ON DELETE CASCADE,
    ticket TEXT NOT NULL, via TEXT,
    PRIMARY KEY(project_id, assumption_id, decision_id, ticket)
  ) WITHOUT ROWID;
  INSERT INTO cutover_dependencies SELECT project_id,assumption_id,decision_id,ticket,via FROM assumption_dependencies;
  DROP TABLE assumption_dependencies;
  ALTER TABLE cutover_dependencies RENAME TO assumption_dependencies;`);
  console.log("Upgraded legacy dependency key on private snapshot");
}
