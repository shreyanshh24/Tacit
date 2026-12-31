import type Database from "better-sqlite3";
import type {Session} from "./session";
import type {ChatMessageRow,MemberRow,TeamRow} from "./db";
import {id,type PgExecutor} from "./database";
import {JOB,OPENS,OWN_CHAT} from "./projectAccess";
import {PROJECT_SUMMARY_COLUMNS} from "./projectSummary";

import {sqliteDriver,postgresDriver,sql,type Row,type Statement,type Steps,type Run,type Transaction} from "./sqlDriver";
type Patch = {error:string}|{mode:string;meta:string}|{content:string;done?:boolean};

export function sqliteAccess(db:Database.Database) {
  const {query,run}=sqliteDriver(db);
  return access(query,run);
}

export function postgresAccess(pg:PgExecutor,transaction?:Transaction) {
  const {query,run}=postgresDriver(pg,transaction);
  return access(query,run,true);
}

function access(query:(stmt:Statement)=>Promise<Row[]>,run:Run,pg=false) {
  const one=async(stmt:Statement):Promise<Row|undefined>=>(await query(stmt))[0];
  const valid=(v:unknown)=>typeof v==="number" && Number.isSafeInteger(v) && v>0;
  return {
    async hasAccounts(){return !!await one(sql("SELECT 1 FROM @.google_accounts LIMIT 1"));},
    async resolve({teamId,memberId,projectId}:Session):Promise<Session>{
      const r=valid(teamId) && await one(sql(`SELECT t.id,m.id member_id,p.id project_id FROM @.teams t
        LEFT JOIN @.members m ON m.team_id=t.id AND m.id=?
        LEFT JOIN @.projects p ON p.id=? AND ${OPENS} WHERE t.id=?`,
        valid(memberId)?memberId:null,valid(projectId)?projectId:null,teamId));
      return {teamId:r?id(r.id):null,memberId:r && r.member_id?id(r.member_id):null,
        projectId:r && r.project_id?id(r.project_id):null};
    },
    async hydrate(session:Session){
      const {teamId,memberId,projectId}=session;
      const team=await one(sql("SELECT id,name,created_at FROM @.teams WHERE id=?",teamId));
      const member=await one(sql(`SELECT m.id,m.team_id,m.name,m.email,m.role,m.created_at,${JOB} AS job FROM @.members m WHERE m.id=? AND m.team_id=?`,memberId,teamId));
      const project=member && await one(sql(`SELECT ${PROJECT_SUMMARY_COLUMNS} FROM @.projects WHERE id=? AND team_id=?`,projectId,teamId));
      return {session,team:(team as unknown as TeamRow)??null,member:(member as unknown as MemberRow)??null,project:project??null};
    },
    issue(previous:string,browser:string,nonce:string,now:number){
      return run((function*():Steps<void>{
        yield sql("DELETE FROM @.login_challenges WHERE expires_at<=? OR browser_hash=?",now,previous);
        yield sql("INSERT INTO @.login_challenges(browser_hash,nonce,expires_at) VALUES(?,?,?)",browser,nonce,now+300000);
      })());
    },
    async challenge(browser:string,now:number){
      return (await one(sql("SELECT nonce FROM @.login_challenges WHERE browser_hash=? AND expires_at>?",browser,now)))?.nonce as string|undefined;
    },
    async claim(browser:string,nonce:string,now:number){
      return !!await one(sql("DELETE FROM @.login_challenges WHERE browser_hash=? AND nonce=? AND expires_at>? RETURNING nonce",browser,nonce,now));
    },
    login(subject:string,email:string,name:string,previous:string,token:string,now:number,expires:number){
      return run((function*():Steps<void>{
        // A new identity has no row to lock yet. Serialize only this subject
        // until commit so concurrent callbacks reuse its team and membership.
        if(pg) yield sql("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))",subject);
        const [account]=yield sql("SELECT member_id FROM @.google_accounts WHERE subject=?",subject);
        let member=account?.member_id;
        if(!member){
          const [team]=yield sql("INSERT INTO @.teams(name) VALUES(?) RETURNING id",name+"'s workspace");
          const [created]=yield sql("INSERT INTO @.members(team_id,name,email,role) VALUES(?,?,?,'Admin') RETURNING id",team.id,name,email);
          member=created.id;
          yield sql("INSERT INTO @.google_accounts(subject,member_id,verified_at) VALUES(?,?,?)",subject,member,now);
        }else{
          // Keep the name they chose here. Guest rows in other workspaces follow the account.
          yield sql(`UPDATE @.members SET email=?,name=CASE WHEN EXISTS(SELECT 1 FROM @.profiles WHERE member_id=?) THEN name ELSE ? END
            WHERE id=? OR id IN (SELECT member_id FROM @.guest_members WHERE account_id=?)`,email,member,name,member,member);
          yield sql("UPDATE @.google_accounts SET verified_at=? WHERE subject=?",now,subject);
        }
        yield sql("DELETE FROM @.auth_sessions WHERE expires_at<=? OR token_hash=?",now,previous);
        yield sql("INSERT INTO @.auth_sessions(token_hash,member_id,expires_at) VALUES(?,?,?)",token,member,expires);
      })());
    },
    // Checked on every request, so removing someone from a project takes effect at once.
    async session(token:string,now:number):Promise<Session|null>{
      const r=await one(sql(`SELECT h.id,h.team_id,p.id project_id,m.id guest_id,m.team_id guest_team_id FROM @.auth_sessions s
        JOIN @.google_accounts g ON g.member_id=s.member_id JOIN @.members h ON h.id=g.member_id
        LEFT JOIN @.projects p ON p.id=s.project_id
        LEFT JOIN @.members m ON (m.id=h.id OR m.id IN (SELECT member_id FROM @.guest_members WHERE account_id=h.id)) AND ${OPENS}
        WHERE s.token_hash=? AND s.expires_at>?`,token,now));
      if(!r) return null;
      return r.guest_id==null?{teamId:id(r.team_id),memberId:id(r.id),projectId:null}
        :{teamId:id(r.guest_team_id),memberId:id(r.guest_id),projectId:id(r.project_id)};
    },
    async select(token:string,projectId:number|null,now:number){
      return !!await one(sql(`UPDATE @.auth_sessions SET project_id=? WHERE token_hash=? AND expires_at>?
        AND (CAST(? AS bigint) IS NULL OR EXISTS(SELECT 1 FROM @.projects p JOIN @.members m ON ${OPENS}
          WHERE p.id=? AND (m.id=auth_sessions.member_id OR m.id IN (SELECT member_id FROM @.guest_members WHERE account_id=auth_sessions.member_id))))
        RETURNING member_id`,projectId,token,now,projectId,projectId));
    },
    async revoke(token:string){await query(sql("DELETE FROM @.auth_sessions WHERE token_hash=?",token));},
    async owns({projectId,memberId,teamId}:Session,conversation:number){
      return !!await one(sql(`SELECT 1 FROM @.chat_conversations c JOIN @.projects p ON p.id=c.project_id
        JOIN @.members m ON ${OPENS} WHERE c.id=? AND p.id=? AND m.id=? AND p.team_id=? AND ${OWN_CHAT}`,
        conversation,projectId,memberId,teamId));
    },
    async history({projectId,teamId,memberId}:Session,conversation:number){
      const rows=await query(sql(`SELECT c.title,x.id,x.conversation_id,x.role,x.mode,x.content,x.sources,x.status,x.meta,x.created_at
        FROM @.chat_conversations c JOIN @.projects p ON p.id=c.project_id
        JOIN @.members m ON ${OPENS} LEFT JOIN @.chat_messages x ON x.conversation_id=c.id
        WHERE c.id=? AND p.id=? AND p.team_id=? AND m.id=? AND ${OWN_CHAT} ORDER BY x.id`,conversation,projectId,teamId,memberId));
      if(!rows.length) return null;
      const title=rows[0].title as string|null;
      const messages=rows.filter(r=>r.id!=null).map(r=>{delete r.title;return r as unknown as ChatMessageRow;});
      return {title,messages};
    },
    beginTurn({teamId,memberId,projectId}:Session,conversation:number|null,mode:string,message:string){
      return run((function*():Steps<{conversationId:number;assistantMessageId:number}>{
        const [allowed]=yield sql(`SELECT p.id FROM @.projects p JOIN @.members m ON ${OPENS}
          WHERE p.id=? AND m.id=? AND p.team_id=?`,projectId,memberId,teamId);
        if(!allowed) throw Error("Invalid project membership");
        const title=message.slice(0,60);
        const [conv]=yield conversation===null
          ?sql("INSERT INTO @.chat_conversations(project_id,member_id,title) VALUES(?,?,?) RETURNING id",projectId,memberId,title)
          :sql(`UPDATE @.chat_conversations SET title=CASE WHEN title IS NULL OR title IN ('','New chat') THEN ? ELSE title END
            WHERE id=? AND project_id=? AND id IN (SELECT c.id FROM @.chat_conversations c JOIN @.members m ON m.id=? WHERE ${OWN_CHAT})
            RETURNING id`,title,conversation,projectId,memberId);
        if(!conv) throw Error("Conversation not found");
        yield sql("INSERT INTO @.chat_messages(conversation_id,role,mode,content,status) VALUES(?,'user',?,?,'done')",conv.id,mode,message);
        const [answer]=yield sql("INSERT INTO @.chat_messages(conversation_id,role,mode,content,status) VALUES(?,'assistant',?,'','streaming') RETURNING id",conv.id,mode);
        return {conversationId:id(conv.id),assistantMessageId:id(answer.id)};
      })());
    },
    async update(project:number,message:number,patch:Patch){
      const change="error" in patch?sql("status='error',content=content || ?",patch.error)
        :"meta" in patch?sql("mode=?,meta=?",patch.mode,patch.meta)
        :sql(patch.done?"content=?,status='done'":"content=?",patch.content);
      await query(sql(`UPDATE @.chat_messages SET ${change.text} WHERE id=? AND role='assistant' AND status='streaming'
        AND conversation_id IN (SELECT id FROM @.chat_conversations WHERE project_id=?)`,...change.args,message,project));
    },
  };
}
