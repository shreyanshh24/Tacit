import {id} from "./database";
import type {ProjectRow} from "./db";
import {sql,type Steps} from "./sqlDriver";
import {one,changed,type Execute} from "./operationDriver";

type Binding={member_id:number;repo:string|null;repository_id:number|null};
type Grant={github_id:number;login:string;encrypted:string};

// Credentials are server-only. Never return the account or Jira row from a route.
export function connectorOperations<A extends boolean>(exec:Execute<A>,pg:boolean){
  return {
    binding:(p:number)=>exec(one<Binding>(sql(`SELECT g.member_id,b.repo,b.repository_id FROM @.projects p
      JOIN @.google_accounts g ON g.member_id=p.owner_member_id
      LEFT JOIN @.github_projects b ON b.project_id=p.id AND b.member_id=g.member_id WHERE p.id=?`,id(p)))),
    account:(member:number)=>exec(one<Grant>(sql("SELECT github_id,login,encrypted FROM @.github_accounts WHERE member_id=?",id(member)))),
    saveAccount:(member:number,github:number,login:string,encrypted:string)=>exec(changed(sql(`INSERT INTO @.github_accounts(member_id,github_id,login,encrypted)
      SELECT member_id,?,?,? FROM @.google_accounts WHERE member_id=?
      ON CONFLICT(member_id) DO UPDATE SET login=excluded.login,encrypted=excluded.encrypted
      WHERE github_accounts.github_id=excluded.github_id RETURNING member_id`,id(github),login,encrypted,id(member))),true),
    rotate:(member:number,previous:string,next:string)=>exec(changed(sql(
      "UPDATE @.github_accounts SET encrypted=? WHERE member_id=? AND encrypted=? RETURNING member_id",next,id(member),previous)),true),
    bind:(p:number,member:number,github:number,repository:number,repo:string)=>exec(changed(sql(`
      INSERT INTO @.github_projects(project_id,member_id,repository_id,repo)
      SELECT p.id,g.member_id,?,? FROM @.projects p JOIN @.github_accounts g ON g.member_id=p.owner_member_id
      WHERE p.id=? AND g.member_id=? AND g.github_id=?
      ON CONFLICT(project_id) DO UPDATE SET member_id=excluded.member_id,repository_id=excluded.repository_id,repo=excluded.repo
      RETURNING project_id`,id(repository),repo,id(p),id(member),id(github))),true),
    disconnect(member:number){
      return exec((function*():Steps<void>{
        for(const table of ["github_attempts","github_projects","github_accounts"])
          yield sql("DELETE FROM @."+table+" WHERE member_id=?",id(member));
      })(),true);
    },
    attempt(p:number,member:number,state:string,session:string,now:number){
      return exec((function*():Steps<void>{
        yield sql("DELETE FROM @.github_attempts WHERE expires_at<=? OR member_id=?",now,id(member));
        const saved=yield sql(`INSERT INTO @.github_attempts(state_hash,session_hash,member_id,project_id,expires_at)
          SELECT ?,?,owner_member_id,id,? FROM @.projects WHERE id=? AND owner_member_id=? RETURNING project_id`,
          state,session,now+600000,id(p),member);
        if(!saved.length) throw Error("GitHub owner changed");
      })(),true);
    },
    consume:(p:number,member:number,state:string,session:string,now:number)=>exec(changed(sql(`DELETE FROM @.github_attempts
      WHERE project_id=? AND member_id=? AND state_hash=? AND session_hash=? AND expires_at>? RETURNING project_id`,
      id(p),id(member),state,session,now)),true),
    jira:(p:number)=>exec(one<ProjectRow>(sql("SELECT * FROM @.projects WHERE id=?",id(p)))),
    saveJira(p:number,owner:number,base:string,email:string,token:string,key:string|null){
      return exec((function*():Steps<boolean>{
        const [current]=yield sql("SELECT jira_base_url,jira_project_key FROM @.projects WHERE id=? AND owner_member_id=?"+(pg?" FOR UPDATE":""),
          id(p),id(owner));
        if(!current) return false;
        yield sql("UPDATE @.projects SET jira_base_url=?,jira_email=?,jira_token=?,jira_project_key=? WHERE id=? AND owner_member_id=?",
          base,email,token,key,p,owner);
        // Mirror SQLite's clear_jira_links trigger.
        if(pg && (current.jira_base_url!==base || current.jira_project_key!==key))
          yield sql("DELETE FROM @.jira_ticket_links WHERE project_id=?",p);
        return true;
      })(),true);
    },
  };
}
