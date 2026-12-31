import {readdirSync,readFileSync} from "node:fs";

// Conservative file inventory, including type-only driver references.
export function dependencies(source:string){
  return /\bgetDb\b|better-sqlite3|node:sqlite|tacit\.db|\.\s*(prepare|transaction|pragma)\s*\(/.test(source);
}

export function inventory(){
  const files=readdirSync(".",{withFileTypes:true}).filter(f=>f.isFile()).map(f=>f.name);
  for(const dir of ["app","components","lib"]){
    for(const name of readdirSync(dir,{recursive:true,encoding:"utf8"})){
      files.push(dir+"/"+name.replaceAll("\\","/"));
    }
  }
  return files.filter(f=>/\.[cm]?[jt]sx?$/.test(f)&&dependencies(readFileSync(f,"utf8"))).sort();
}

export const classified={
  storesAndDrivers:[
    "authChatStore","database","db","decisionStore","featureStore","memoryStore","operationDriver",
    "operationsStore","sqlDriver","teamStore","workspaceDb",
  ].map(name=>"lib/"+name+".ts"),
  // SQLite graph queries, schema setup, offline audits and synchronous fixture helpers.
  sqliteCompatibility:[
    "agents/scrumDecisionMemory","agents/testOutcomes","assumptionChanges","currentDecisions",
    "decisionLinks","decisionVersions","jiraLinks","projectScope","sourceAudit",
  ].map(name=>"lib/"+name+".ts"),
  infrastructure:["lib/retrievalWorker.mjs","next.config.ts"],
};
