import Database from "better-sqlite3";
import { readFileSync } from "node:fs";

// Never import lib/db here. Its startup migrations can write to the source.
interface Target {
  query(sql:string, params?:unknown[]):Promise<{rows:Record<string,unknown>[]}>;
}
const columns = {
  teams: "id,name,created_at",
  members: "id,team_id,name,email,created_at,role",
  projects: "id,team_id,name,owner_member_id,jira_project_key,created_at",
  documents: "id,source,source_id,author,ts,title,content,embedding_text,embedding_blob,project_id,member_id,linked_jira_key,linked_jira_url,sync_origin,quarantined_at,superseded_at,source_deleted_at",
  decisions: "id,title,decision,reasoning,alternatives,people,outcome,ts,source_ids,project_id,source_document_id",
  decision_versions: "project_id,previous_id,decision_id,version,changed_by,changed_at,reason",
};

export function sameValue(value:unknown, actual:unknown) {
  if (Buffer.isBuffer(value)) return actual instanceof Uint8Array && value.equals(actual);
  if (typeof value === "bigint") return String(value) === String(actual);
  return value === actual;
}

const extraTables = "plans assumptions interviews activities comments activity_tags chat_conversations chat_messages agents agent_runs google_accounts auth_sessions login_challenges github_accounts github_projects github_attempts decision_extraction_sources jira_issue_deletions decision_ticket_links jira_ticket_links assumption_dependencies assumption_resolutions source_review_acknowledgments test_outcomes scrum_evidence scrum_proposals ai_usage profiles guest_members project_access project_codes project_requests project_invites".split(" ");

export async function fullMapping(source: Database.Database, pg: Target) {
  const tables = [...Object.keys(columns), ...extraTables];
  const actual = source.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*'").pluck().all() as string[];
  for (const name of actual) if (!tables.includes(name)) throw Error("Unmapped table "+name);
  const {rows} = await pg.query(`SELECT table_name,column_name FROM information_schema.columns
    WHERE table_schema='tacit_full' ORDER BY ordinal_position`);
  const result: Record<string,string> = {};
  for (const table of tables) {
    const names = rows.filter(r=>r.table_name===table).map(r=>String(r.column_name));
    if (!names.length || !names.every(n=>/^[a-z_]+$/.test(n))) throw Error("Invalid staging schema");
    const expected = names.join(",").replace("embedding_text,embedding_blob","embedding").split(",");
    const src = (source.pragma("table_info("+table+")") as {name:string}[]).map(c=>c.name);
    for (const key of new Set([...expected,...src])) {
      if (!src.includes(key) || !expected.includes(key)) throw Error("Unmapped column "+table+"."+key);
    }
    result[table]=names.join(",");
  }
  return result;
}

function checkScope(source:Database.Database) {
  // These links span multiple tables and cannot be checked by single-column FKs.
  const checks: [string,string][] = [
    ...["test_outcomes","scrum_proposals"].map(t=>[t,`JOIN agent_runs r ON r.id=a.run_id
      JOIN agents g ON g.id=r.agent_id WHERE g.project_id IS NOT a.project_id`] as [string,string]),
    ...["assumption_dependencies","assumption_resolutions"].map(t=>[t,`JOIN assumptions s ON s.id=a.assumption_id
      LEFT JOIN plans p ON p.id=s.plan_id WHERE p.project_id IS NOT a.project_id`] as [string,string]),
    ["source_review_acknowledgments",`WHERE (a.record_type='decision' AND NOT EXISTS
      (SELECT 1 FROM decisions d WHERE d.id=a.record_id AND d.project_id=a.project_id))
      OR (a.record_type='answer' AND NOT EXISTS (SELECT 1 FROM chat_messages m
      JOIN chat_conversations c ON c.id=m.conversation_id WHERE m.id=a.record_id
      AND m.role='assistant' AND c.project_id=a.project_id))`],
  ];
  for (const [table,join] of checks) {
    if(source.prepare("SELECT 1 FROM "+table+" a "+join+" LIMIT 1").get())
      throw Error("Invalid project link in "+table);
  }
}

export function copyCore(path:string, pg:Target) {
  return copySnapshot(path,pg,"tacit_core");
}

export function copyFull(path:string, pg:Target) {
  return copySnapshot(path,pg,"tacit_full");
}

async function copySnapshot(path:string, pg:Target, namespace:"tacit_core"|"tacit_full") {
  const full=namespace==="tacit_full";
  let schema = readFileSync(new URL("./postgres-core.sql",import.meta.url),"utf8");
  if(full) schema = schema.replaceAll("tacit_core",namespace) + "\n" +
    readFileSync(new URL("./postgres-full.sql",import.meta.url),"utf8") + "\n;" +
    readFileSync(new URL("./postgres-team.sql",import.meta.url),"utf8").replace(/^--.*$/gm,"");
  const source = new Database(path,{readonly:true,fileMustExist:true});
  const counts:Record<string,number> = {unassigned_documents:0};
  try {
    source.defaultSafeIntegers(true);
    source.exec("BEGIN");
    if (source.pragma("quick_check",{simple:true}) !== "ok") throw Error("SQLite integrity check failed");
    const scoped = [["documents","member_id"],["decision_versions","changed_by"]];
    if(full) {
      checkScope(source);
      scoped.push(["auth_sessions","member_id"],["github_projects","member_id"],["github_attempts","member_id"],
        ["chat_conversations","member_id"],["activities","member_id"],["interviews","answered_by"],
        ["source_review_acknowledgments","reviewer_id"],["test_outcomes","reviewed_by"],
        ["scrum_proposals","reviewed_by"],["assumption_resolutions","reviewed_by"]);
    }
    for (const [table,member] of scoped) {
      if(source.prepare(`SELECT 1 FROM ${table} a JOIN projects p ON p.id=a.project_id
          LEFT JOIN members m ON m.id=a.${member} AND m.team_id=p.team_id
          WHERE a.${member} IS NOT NULL AND m.id IS NULL LIMIT 1`).get()) {
        throw Error("Invalid project membership in "+table);
      }
    }
    await pg.query("BEGIN");
    try {
      for(const statement of schema.split(";")) if(statement.trim()) await pg.query(statement);
      const mapping=full ? await fullMapping(source,pg) : columns;
      for(const [table,fields] of Object.entries(mapping)) {
        counts[table]=0;
        const names=fields.split(",");
        const select=fields.replace("embedding_text,embedding_blob",
          "CASE WHEN typeof(embedding)='text' THEN embedding END AS embedding_text,"+
          "CASE WHEN typeof(embedding)='blob' THEN embedding END AS embedding_blob,typeof(embedding) AS encoding");
        const params=names.map((_,i)=>"$"+(i+1)).join(",");
        const rows=source.prepare(`SELECT ${select} FROM ${table}`).iterate() as Iterable<Record<string,unknown>>;
        for(const row of rows) {
          if(table==="documents" && !["text","blob","null"].includes(String(row.encoding))) {
            throw Error("Unsupported document embedding type");
          }
          const dest=table==="documents" && row.project_id===null ? "unassigned_documents" : table;
          const values=names.map(key=>typeof row[key]==="bigint" ? String(row[key]) : row[key]);
          const result=await pg.query(`INSERT INTO ${namespace}.${dest} (${fields}) VALUES (${params}) RETURNING ${fields}`,values);
          if(!names.every(key=>sameValue(row[key],result.rows[0]?.[key]))) throw Error("Value mismatch in "+dest);
          counts[dest]++;
        }
        if(names.includes("id")) {
          // AUTOINCREMENT may be ahead of the largest surviving row after deletion.
          const high=source.prepare(`SELECT max(coalesce((SELECT seq FROM sqlite_sequence WHERE name=?),0),
            coalesce(max(id),0)) FROM ${table}`).pluck().get(table) as bigint;
          if(high>BigInt(0)) await pg.query(
            "SELECT setval(pg_get_serial_sequence($1,'id'),$2::bigint,true)",[namespace+"."+table,String(high)]);
        }
      }
      for(const [table,n] of Object.entries(counts)) {
        const {rows}=await pg.query(`SELECT count(*) AS n FROM ${namespace}.${table}`);
        if(Number(rows[0].n)!==n) throw Error("Count mismatch in "+table);
      }
      await pg.query("COMMIT");
      return counts;
    } catch(error) {
      await pg.query("ROLLBACK");
      throw error;
    }
  } finally {
    source.close();
  }
}
