import type Database from "better-sqlite3";
import { isDeepStrictEqual } from "node:util";
import type { ChatConversationRow, ProjectRow } from "./db";
import { PROJECT_SUMMARY_COLUMNS } from "./projectSummary";
import { OPENS, OWN_CHAT } from "./projectAccess";

type Summary = Pick<ProjectRow,"id"|"team_id"|"name"|"owner_member_id"|"jira_project_key"|"created_at">;
type Member = {teamId:number; memberId:number};
type Project = Member & {projectId:number};
type Row = Record<string, unknown>;
export interface PgExecutor {
  query(text:string, values:unknown[]):Promise<{rows:Row[]}>;
}

export interface WorkspaceStore {
  projects(teamId:number):Promise<Summary[]>;
  conversations(scope:Project):Promise<ChatConversationRow[]>;
  createProject(scope:Member,name:string):Promise<Summary>;
  createConversation(scope:Project):Promise<number>;
}

// PostgreSQL returns BIGINT as text. Avoid rounding two different tenant IDs
// to the same JS number. Keep nullable foreign keys nullable.
export function id(value:unknown) {
  const n=Number(value);
  if (!Number.isSafeInteger(n) || n<=0) throw Error("Invalid database ID");
  return n;
}

function project(row:Row):Summary {
  return {
    id:id(row.id), team_id:id(row.team_id), name:row.name as string,
    owner_member_id:row.owner_member_id==null ? null : id(row.owner_member_id),
    jira_project_key:row.jira_project_key as string|null, created_at:row.created_at as string,
  };
}

// Only static identifiers enter SQL. Values are bound by either driver.
// Guarded INSERT ... SELECT makes authorization and creation one operation.
function repositories(prefix:""|"tacit_full.", bind:(index:number)=>string,
  query:(sql:string,values:unknown[])=>Promise<Row[]>):WorkspaceStore {
  const opens=OPENS.replaceAll("@.",prefix),ownChat=OWN_CHAT.replaceAll("@.",prefix);
  return {
    async projects(teamId) {
      const rows=await query(`SELECT ${PROJECT_SUMMARY_COLUMNS} FROM ${prefix}projects
        WHERE team_id=${bind(1)} ORDER BY created_at ASC NULLS FIRST, id ASC`,[id(teamId)]);
      return rows.map(project);
    },
    async createProject({teamId,memberId},name) {
      const [row]=await query(`INSERT INTO ${prefix}projects(team_id,owner_member_id,name)
        SELECT team_id,id,${bind(1)} FROM ${prefix}members
        WHERE team_id=${bind(2)} AND id=${bind(3)} RETURNING ${PROJECT_SUMMARY_COLUMNS}`,
        [name,id(teamId),id(memberId)]);
      if (!row) throw Error("Invalid team membership");
      return project(row);
    },
    async conversations({teamId,memberId,projectId}) {
      const rows=await query(`SELECT c.id,c.project_id,c.member_id,c.title,c.created_at
        FROM ${prefix}chat_conversations c JOIN ${prefix}projects p ON p.id=c.project_id
        JOIN ${prefix}members m ON ${opens}
        WHERE p.team_id=${bind(1)} AND m.id=${bind(2)} AND p.id=${bind(3)} AND ${ownChat}
        ORDER BY c.id DESC LIMIT 50`,[id(teamId),id(memberId),id(projectId)]);
      return rows.map(r=>({
        id:id(r.id), project_id:id(r.project_id), member_id:r.member_id==null ? null : id(r.member_id),
        title:r.title as string|null, created_at:r.created_at as string,
      }));
    },
    async createConversation({teamId,memberId,projectId}) {
      const [row]=await query(`INSERT INTO ${prefix}chat_conversations(project_id,member_id,title)
        SELECT p.id,m.id,'New chat' FROM ${prefix}projects p JOIN ${prefix}members m ON ${opens}
        WHERE p.team_id=${bind(1)} AND m.id=${bind(2)} AND p.id=${bind(3)} RETURNING id`,
        [id(teamId),id(memberId),id(projectId)]);
      if (!row) throw Error("Invalid project membership");
      return id(row.id);
    },
  };
}

export function sqliteStore(db:Database.Database) {
  return repositories("",()=>"?",async(sql,values)=>db.prepare(sql).all(...values) as Row[]);
}

export function postgresStore(pg:PgExecutor) {
  return repositories("tacit_full.",i=>"$"+i,async(sql,values)=>(await pg.query(sql,values)).rows);
}

export class VerificationError extends Error {}

export async function verified<T>(primary:()=>Promise<T>, candidate:()=>Promise<T>) {
  const expected=await primary();
  let actual:T;
  try { actual=await candidate(); }
  catch { throw new VerificationError("PostgreSQL unavailable"); }
  if (!isDeepStrictEqual(expected,actual)) throw new VerificationError("PostgreSQL snapshot mismatch");
  return actual;
}

// Until all workflows are portable, the live app has exactly one writer.
export function selectStore(mode:string, sqlite:WorkspaceStore, postgres?:WorkspaceStore):WorkspaceStore {
  if (mode==="sqlite") return sqlite;
  if (mode!=="verify-postgres") throw Error("Invalid TACIT_DB_MODE. Use sqlite or verify-postgres.");
  if (!postgres) throw Error("PostgreSQL verification requires a target");
  return {
    ...sqlite,
    projects:team=>verified(()=>sqlite.projects(team),()=>postgres.projects(team)),
    conversations:scope=>verified(()=>sqlite.conversations(scope),()=>postgres.conversations(scope)),
  };
}
