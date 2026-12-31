import Database from "better-sqlite3";
import { sqliteAccess,postgresAccess } from "../lib/authChatStore";
import { verified,sqliteStore, postgresStore, selectStore } from "../lib/database";
import type {Pool} from "pg";

import {sqliteOperations,postgresOperations} from "../lib/operationsStore";
import {sqliteDecisions,postgresDecisions} from "../lib/decisionStore";
import {sqliteMemory,postgresMemory} from "../lib/memoryStore";
import {requireProjectId} from "../lib/projectScope";
import {decodeEmbedding} from "../lib/vectorMath.mjs";

export async function compareStores(file:string,pool:Pool) {
  // Do not run the application's SQLite startup migrations during comparison.
  const source=new Database(file,{readonly:true,fileMustExist:true});
  try {
    source.exec("BEGIN");
    const client=await pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const {rows:[settings]}=await client.query("SHOW transaction_read_only");
      if(settings.transaction_read_only!=="on") throw Error("Expected read-only PostgreSQL");
      const store=selectStore("verify-postgres",sqliteStore(source),postgresStore(client));
      const teams=source.prepare("SELECT id FROM teams").pluck().all() as number[];
      const local=sqliteAccess(source), snapshot=postgresAccess(client);
      const memory=sqliteMemory(source), pgMemory=postgresMemory(client);
      const localGraph=sqliteDecisions(source),remoteGraph=postgresDecisions(client);
      const ops=sqliteOperations(source),pgOps=postgresOperations(client);
      const scheduled=await verified(async()=>ops.scheduled(),()=>pgOps.scheduled());
      await verified(async()=>ops.watchers(),()=>pgOps.watchers());
      const counts={agents:0,runs:0,scheduled:scheduled.length,proposals:0,outcomes:0,githubBindings:0,jiraConnections:0,usage:0};
      let decisions=0,versions=0,ticketLinks=0,relatedLinks=0,warnings=0;
      let documents=0,searches=0;
      let projects=0, conversations=0, messages=0;
      for(const teamId of teams) {
        const memberId=source.prepare("SELECT min(id) FROM members WHERE team_id=?").pluck().get(teamId) as number|null;
        for(const project of await store.projects(teamId)) {
          if(!memberId) throw Error("No member available for project verification");
          projects++;
          const pid=requireProjectId(project.id);
          const agents=await verified(async()=>ops.agents(pid),()=>pgOps.agents(pid));
          counts.agents+=agents.length;
          await verified(async()=>ops.latest(pid),()=>pgOps.latest(pid));
          for(const agent of agents){
            const runs=await verified(async()=>ops.runs(pid,agent.id),()=>pgOps.runs(pid,agent.id));
            counts.runs+=runs.length;
          }
          counts.proposals+=(await verified(async()=>ops.proposals(pid),()=>pgOps.proposals(pid))).length;
          counts.outcomes+=(await verified(async()=>ops.outcomes(pid),()=>pgOps.outcomes(pid))).length;
          counts.usage+=(await verified(async()=>ops.usage(pid),()=>pgOps.usage(pid))).length;
          const binding=await verified(async()=>ops.binding(pid),()=>pgOps.binding(pid));
          if(binding?.repository_id) counts.githubBindings++;
          // Neither credentials nor payloads are logged, even on mismatch.
          const jira=await verified(async()=>ops.jira(pid),()=>pgOps.jira(pid));
          if(jira?.jira_token) counts.jiraConnections++;
          await verified(()=>memory.captures(pid),()=>pgMemory.captures(pid));
          await verified(()=>memory.extraction(pid),()=>pgMemory.extraction(pid));
          const docs=source.prepare("SELECT id,embedding FROM documents WHERE project_id=? ORDER BY id").all(pid) as {id:number;embedding:unknown}[];
          const history=await verified(()=>localGraph.history(pid),()=>remoteGraph.history(pid));
          decisions+=history.length;
          versions+=history.filter(row=>row.version>1).length;
          const links=await verified(()=>localGraph.links(pid),()=>remoteGraph.links(pid));
          ticketLinks+=links.tickets.length;
          relatedLinks+=links.related.length;
          const keys=[...new Set([...links.tickets.map(r=>String(r.ticket)),...links.related.flatMap(r=>[String(r.ticket),String(r.related)])])];
          for(const key of keys) await verified(()=>localGraph.memory(pid,[key]),()=>remoteGraph.memory(pid,[key]));
          const flags=await verified(()=>localGraph.warnings(pid),()=>remoteGraph.warnings(pid));
          for(const list of flags.values()) warnings+=list.length;
          const ids=docs.map(doc=>doc.id);
          await verified(()=>localGraph.successors(pid,ids),()=>remoteGraph.successors(pid,ids));
          const pgDocs=await client.query("SELECT id,embedding_text,embedding_blob FROM tacit_full.documents WHERE project_id=$1 ORDER BY id",[pid]);
          if(docs.length!==pgDocs.rows.length) throw Error("Document count mismatch");
          let probe:number[]|null=null;
          for(const [i,doc] of docs.entries()){
            const other=pgDocs.rows[i];
            if(Number(other.id)!==doc.id) throw Error("Document ID mismatch");
            await verified(async()=>doc.embedding,async()=>other.embedding_blob??other.embedding_text);
            await verified(()=>memory.versions(pid,{id:doc.id}),()=>pgMemory.versions(pid,{id:doc.id}));
            probe??=decodeEmbedding(doc.embedding);
            documents++;
          }
          if(probe){
            const vector=probe;
            await verified(()=>memory.search(pid,vector,8),()=>pgMemory.search(pid,vector,8));
            searches++;
          }
          const scope={teamId,memberId,projectId:project.id};
          await verified(()=>local.hydrate(scope),()=>snapshot.hydrate(scope));
          for(const {id} of await store.conversations(scope)){
            const history=await verified(()=>local.history(scope,id),()=>snapshot.history(scope,id));
            if(!history) throw Error("Missing conversation");
            messages+=history.messages.length;
            conversations++;
          }
        }
      }
      console.log("Matched agent and integration data",counts);
      console.log("Matched workspace, chat and memory",{teams:teams.length,projects,conversations,messages,documents,searches,decisions,versions,ticketLinks,relatedLinks,warnings});
    } finally {
      try { await client.query("ROLLBACK"); } finally { client.release(); }
    }
  } finally {
    source.close();
  }
}
