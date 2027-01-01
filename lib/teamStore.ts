import type {Database} from "better-sqlite3";
import type {PgExecutor} from "./database";
import {PROJECT_SUMMARY_COLUMNS} from "./projectSummary";
import {JOB,OPENS} from "./projectAccess";
import {sql,type Row,type Steps,type Transaction} from "./sqlDriver";
import {asyncOperations,one,rows,syncOperations,timestamp,type Execute} from "./operationDriver";

export const sqliteTeams=(db:Database)=>teams(syncOperations(db),false);
export const postgresTeams=(pg:PgExecutor,tx?:Transaction)=>teams(asyncOperations(pg,tx),true);

export interface Person {id:number;name:string;email:string|null;job:string|null;owner:boolean;guest:boolean}
export interface Invite {projectId:number;project:string;from:string}
export interface JoinRequest {accountId:number;name:string;email:string|null;job:string|null;createdAt:string}
type Home={memberId:number;teamId:number;name:string;email:string|null;job:string|null};
type Joined={status:"joined"|"pending";projectId:number;project:string};
type Failure={error:string};

const MAX_WAITING=10,MAX_INVITES=50;
/** The owner counts too. */
export const MAX_PEOPLE=10;
const FULL={error:`A project can have ${MAX_PEOPLE} people. Remove someone first.`};

function teams<A extends boolean>(run:Execute<A>,pg:boolean){
  const lock=pg?" FOR UPDATE":"";

  /** The person behind any of their member rows. */
  function* home(member:number):Steps<Home|undefined>{
    const row=yield* one<{id:number;team_id:number;name:string;email:string|null;job:string|null}>(sql(`SELECT m.id,m.team_id,m.name,m.email,${JOB} AS job FROM @.members m
      WHERE m.id=coalesce((SELECT account_id FROM @.guest_members WHERE member_id=?),?)`,member,member));
    return row && {memberId:row.id,teamId:row.team_id,name:row.name,email:row.email,job:row.job};
  }
  function* account(member:number):Steps<Home>{
    const person=yield* home(member);
    if(!person || !(yield* one(sql("SELECT 1 FROM @.google_accounts WHERE member_id=?",person.memberId)))) throw Error("Google account required");
    return person;
  }
  /** Locks the project so two answers to one request cannot both win. */
  function* owned(project:number,member:number):Steps<{id:number;team_id:number;name:string}|undefined>{
    return yield* one(sql("SELECT id,team_id,name FROM @.projects WHERE id=? AND owner_member_id=?"+lock,project,member));
  }
  function* admit(project:{id:number;team_id:number},person:Omit<Home,"job">):Steps<void>{
    if(person.teamId!==project.team_id){
      const known=yield* one<{member_id:number}>(sql("SELECT member_id FROM @.guest_members WHERE team_id=? AND account_id=?",project.team_id,person.memberId));
      let guest=known?.member_id;
      if(!guest){
        guest=(yield* one<{id:number}>(sql("INSERT INTO @.members(team_id,name,email,role,created_at) VALUES(?,?,?,'Member',?) RETURNING id",
          project.team_id,person.name,person.email,timestamp())))!.id;
        yield sql("INSERT INTO @.guest_members(member_id,account_id,team_id) VALUES(?,?,?)",guest,person.memberId,project.team_id);
      }
      yield sql("INSERT INTO @.project_access(project_id,member_id,joined_at) VALUES(?,?,?) ON CONFLICT(project_id,member_id) DO NOTHING",project.id,guest,timestamp());
    }
    yield sql("DELETE FROM @.project_requests WHERE project_id=? AND account_id=?",project.id,person.memberId);
    if(person.email) yield sql("DELETE FROM @.project_invites WHERE project_id=? AND email=?",project.id,person.email.toLowerCase());
  }
  /** Call with the project locked, so two people cannot take the last place. */
  function* full(project:number):Steps<boolean>{
    return Number((yield* one<{n:unknown}>(sql("SELECT count(*) AS n FROM @.project_access WHERE project_id=?",project)))!.n)>=MAX_PEOPLE-1;
  }
  function* inside(project:number,person:Omit<Home,"job">):Steps<boolean>{
    return !!(yield* one(sql(`SELECT 1 FROM @.projects p JOIN @.members m ON ${OPENS}
      WHERE p.id=? AND (m.id=? OR m.id IN (SELECT member_id FROM @.guest_members WHERE account_id=?))`,project,person.memberId,person.memberId)));
  }

  return {
    home:(member:number)=>run(home(member)),
    /** Projects this person joined in other workspaces. */
    joined:(member:number)=>run((function*(){
      const person=yield* home(member);
      if(!person) return [];
      const columns=PROJECT_SUMMARY_COLUMNS.split(",").map(c=>"p."+c.trim()).join(",");
      return yield* rows<Row & {id:number;name:string}>(sql(`SELECT ${columns} FROM @.projects p JOIN @.project_access a ON a.project_id=p.id
        JOIN @.guest_members g ON g.member_id=a.member_id WHERE g.account_id=? ORDER BY a.joined_at,p.id`,person.memberId));
    })()),
    people:(project:number,showEmail:boolean)=>run((function*(){
      const found=yield* rows<{id:number;name:string;email:string|null;job:string|null;owner:unknown;guest:unknown}>(sql(`SELECT m.id,m.name,m.email,${JOB} AS job,
        CASE WHEN p.owner_member_id=m.id THEN 1 ELSE 0 END AS owner,
        CASE WHEN EXISTS(SELECT 1 FROM @.guest_members g WHERE g.member_id=m.id) THEN 1 ELSE 0 END AS guest
        FROM @.projects p JOIN @.members m ON ${OPENS} WHERE p.id=? ORDER BY 5 DESC,lower(m.name),m.id`,project));
      return found.map((m):Person=>({id:m.id,name:m.name,email:showEmail?m.email:null,job:m.job,owner:Number(m.owner)===1,guest:Number(m.guest)===1}));
    })()),
    saveProfile:(member:number,name:string,job:string)=>run((function*(){
      const person=yield* account(member);
      yield sql("INSERT INTO @.profiles(member_id,job) VALUES(?,?) ON CONFLICT(member_id) DO UPDATE SET job=excluded.job",person.memberId,job);
      yield sql("UPDATE @.members SET name=? WHERE id=? OR id IN (SELECT member_id FROM @.guest_members WHERE account_id=?)",name,person.memberId,person.memberId);
    })(),true),

    /** Everything waiting for this person. */
    inbox:(member:number)=>run((function*(){
      const person=yield* account(member);
      const invites=yield* rows<{project_id:number;name:string;owner:string}>(sql(`SELECT i.project_id,p.name,coalesce(o.name,'') AS owner
        FROM @.project_invites i JOIN @.projects p ON p.id=i.project_id LEFT JOIN @.members o ON o.id=p.owner_member_id
        WHERE i.email=? ORDER BY i.created_at,i.project_id`,(person.email??"").toLowerCase()));
      const asked=yield* rows<{project_id:number;name:string;status:string}>(sql(`SELECT r.project_id,p.name,r.status
        FROM @.project_requests r JOIN @.projects p ON p.id=r.project_id WHERE r.account_id=? ORDER BY r.created_at,r.project_id`,person.memberId));
      return {invites:invites.map((i):Invite=>({projectId:i.project_id,project:i.name,from:i.owner})),
        requests:asked.map(r=>({projectId:r.project_id,project:r.name,status:r.status}))};
    })()),
    ask:(member:number,code:string)=>run((function*():Steps<Joined|Failure>{
      const person=yield* account(member);
      const project=yield* one<{id:number;team_id:number;name:string}>(sql(`SELECT p.id,p.team_id,p.name FROM @.projects p
        JOIN @.project_codes k ON k.project_id=p.id WHERE k.code=?`+(pg?" FOR UPDATE OF p":""),code));
      if(!project) return {error:"No project has that code. Check it with the project owner."};
      const done={projectId:project.id,project:project.name};
      if(yield* inside(project.id,person)) return {status:"joined",...done};
      if(yield* one(sql("SELECT 1 FROM @.project_invites WHERE project_id=? AND email=?",project.id,(person.email??"").toLowerCase()))){
        if(yield* full(project.id)) return FULL;
        yield* admit(project,person);
        return {status:"joined",...done};
      }
      const waiting=(yield* one<{n:unknown}>(sql("SELECT count(*) AS n FROM @.project_requests WHERE account_id=? AND status='pending' AND project_id<>?",person.memberId,project.id)))!;
      if(Number(waiting.n)>=MAX_WAITING) return {error:"You already have 10 requests waiting. Wait for an answer first."};
      yield sql(`INSERT INTO @.project_requests(project_id,account_id,status,created_at) VALUES(?,?,'pending',?)
        ON CONFLICT(project_id,account_id) DO UPDATE SET status='pending',created_at=excluded.created_at`,project.id,person.memberId,timestamp());
      return {status:"pending",...done};
    })(),true),
    withdraw:(member:number,project:number)=>run((function*(){
      const person=yield* account(member);
      yield sql("DELETE FROM @.project_requests WHERE project_id=? AND account_id=?",project,person.memberId);
    })(),true),
    answerInvite:(member:number,project:number,accept:boolean)=>run((function*():Steps<Failure|undefined>{
      const person=yield* account(member);
      const found=yield* one<{id:number;team_id:number}>(sql("SELECT id,team_id FROM @.projects WHERE id=?"+lock,project));
      const email=(person.email??"").toLowerCase();
      if(!found || !(yield* one(sql("SELECT 1 FROM @.project_invites WHERE project_id=? AND email=?",project,email)))) return {error:"This invite is no longer open."};
      if(accept && (yield* full(project))) return FULL;
      if(accept) yield* admit(found,person);
      else yield sql("DELETE FROM @.project_invites WHERE project_id=? AND email=?",project,email);
    })(),true),

    /** What the owner manages. Undefined for anyone else. */
    manage:(project:number,member:number)=>run((function*(){
      if(!(yield* one(sql("SELECT 1 FROM @.projects WHERE id=? AND owner_member_id=?",project,member)))) return;
      const code=yield* one<{code:string}>(sql("SELECT code FROM @.project_codes WHERE project_id=?",project));
      const requests=yield* rows<{account_id:number;name:string;email:string|null;job:string|null;created_at:string}>(sql(`SELECT r.account_id,m.name,m.email,${JOB} AS job,r.created_at
        FROM @.project_requests r JOIN @.members m ON m.id=r.account_id WHERE r.project_id=? AND r.status='pending' ORDER BY r.created_at,r.account_id`,project));
      const invites=yield* rows<{email:string}>(sql("SELECT email FROM @.project_invites WHERE project_id=? ORDER BY created_at,email",project));
      return {code:code?.code??null,invites:invites.map(i=>i.email),
        requests:requests.map((r):JoinRequest=>({accountId:r.account_id,name:r.name,email:r.email,job:r.job,createdAt:r.created_at}))};
    })()),
    setCode:(project:number,member:number,code:string)=>run((function*(){
      if(!(yield* owned(project,member))) return false;
      yield sql("INSERT INTO @.project_codes(project_id,code) VALUES(?,?) ON CONFLICT(project_id) DO UPDATE SET code=excluded.code",project,code);
      return true;
    })(),true),
    invite:(project:number,member:number,email:string)=>run((function*():Steps<{status:"invited"|"joined"}|Failure|undefined>{
      const found=yield* owned(project,member);
      if(!found) return;
      const person=yield* one<{id:number;team_id:number;name:string;email:string}>(sql(`SELECT m.id,m.team_id,m.name,m.email FROM @.members m
        JOIN @.google_accounts g ON g.member_id=m.id WHERE lower(m.email)=? ORDER BY g.verified_at DESC LIMIT 1`,email));
      if(person){
        const known={memberId:person.id,teamId:person.team_id,name:person.name,email:person.email};
        if(yield* inside(project,known)) return {error:"They are already in this project."};
        // They already asked, so inviting them is the answer.
        if(yield* one(sql("SELECT 1 FROM @.project_requests WHERE project_id=? AND account_id=? AND status='pending'",project,person.id))){
          if(yield* full(project)) return FULL;
          yield* admit(found,known);
          return {status:"joined"};
        }
      }
      const open=(yield* one<{n:unknown}>(sql("SELECT count(*) AS n FROM @.project_invites WHERE project_id=?",project)))!;
      if(Number(open.n)>=MAX_INVITES) return {error:"This project already has 50 open invites."};
      yield sql("INSERT INTO @.project_invites(project_id,email,created_at) VALUES(?,?,?) ON CONFLICT(project_id,email) DO NOTHING",project,email,timestamp());
      return {status:"invited"};
    })(),true),
    uninvite:(project:number,member:number,email:string)=>run((function*(){
      if(!(yield* owned(project,member))) return false;
      yield sql("DELETE FROM @.project_invites WHERE project_id=? AND email=?",project,email);
      return true;
    })(),true),
    decide:(project:number,member:number,asker:number,accept:boolean)=>run((function*():Steps<Failure|{status:"done"}|undefined>{
      const found=yield* owned(project,member);
      if(!found) return;
      if(!(yield* one(sql("SELECT 1 FROM @.project_requests WHERE project_id=? AND account_id=? AND status='pending'",project,asker)))) return {error:"This request is no longer open."};
      if(accept && (yield* full(project))) return FULL;
      if(accept) yield* admit(found,(yield* home(asker))!);
      else yield sql("UPDATE @.project_requests SET status='declined' WHERE project_id=? AND account_id=?",project,asker);
      return {status:"done"};
    })(),true),
    /** The owner removes someone, or a guest leaves. What they made stays, with their name on it. */
    remove:(project:number,member:number,target:number)=>run((function*(){
      if(member!==target && !(yield* owned(project,member))) return false;
      return (yield sql("DELETE FROM @.project_access WHERE project_id=? AND member_id=? RETURNING member_id",project,target)).length===1;
    })(),true),
  };
}
