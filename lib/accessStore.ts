import type {PgExecutor} from "./database";
import {sql,type Steps,type Transaction} from "./sqlDriver";
import {asyncOperations,one,rows,timestamp,type Execute} from "./operationDriver";

// Who may use the public site, how much, and the sample everyone shares.
// Only hosted mode has these tables.
export const postgresAccessRules=(pg:PgExecutor,tx?:Transaction)=>rules(asyncOperations(pg,tx));

export type AccessStatus="none"|"pending"|"accepted"|"declined"|"removed";
export interface Gate {accountId:number;email:string;status:AccessStatus;sample:boolean;owner:string;ownerStatus:AccessStatus}
export interface AccessPerson {email:string;name:string;reason:string;status:Exclude<AccessStatus,"none">;projectLimit:number;createdAt:string;projects:number;aiToday:number;signedIn:boolean}

export interface SiteQuestion {id:string;name:string;email:string;message:string;createdAt:string}

export const PROJECT_LIMIT=3;
const MAX_PENDING=500;
const today=()=>new Date().toISOString().slice(0,10);
const ACCOUNT="coalesce((SELECT account_id FROM @.guest_members WHERE member_id=?),?)";

export function rules<A extends boolean>(run:Execute<A>){
  return {
    /** Everything needed to decide whether this person may open this project. */
    gate:(member:number,project:number|null)=>run((function*():Steps<Gate|undefined>{
      const row=yield* one<{id:number;email:string|null;status:AccessStatus|null;sample:unknown;owner:string|null;owner_status:AccessStatus|null}>(sql(`
        SELECT a.id,lower(a.email) AS email,x.status,
          CASE WHEN EXISTS(SELECT 1 FROM @.shared_sample s WHERE s.project_id=p.id) THEN 1 ELSE 0 END AS sample,
          lower(o.email) AS owner,y.status AS owner_status
        FROM @.members a JOIN @.google_accounts g ON g.member_id=a.id
        LEFT JOIN @.access_people x ON x.email=lower(a.email)
        LEFT JOIN @.projects p ON p.id=? LEFT JOIN @.members o ON o.id=p.owner_member_id
        LEFT JOIN @.access_people y ON y.email=lower(o.email)
        WHERE a.id=${ACCOUNT}`,project,member,member));
      return row && {accountId:row.id,email:row.email??"",status:row.status??"none",sample:Number(row.sample)===1,
        owner:row.owner??"",ownerStatus:row.owner_status??"none"};
    })()),
    /** Asking again updates a waiting request. It never reopens one that was answered. */
    request:(email:string,name:string,reason:string)=>run((function*():Steps<"new"|"known"|"full">{
      if(yield* one(sql("SELECT 1 FROM @.access_people WHERE email=?",email))){
        yield sql("UPDATE @.access_people SET name=?,reason=? WHERE email=? AND status='pending'",name,reason,email);
        return "known";
      }
      const waiting=(yield* one<{n:unknown}>(sql("SELECT count(*) AS n FROM @.access_people WHERE status='pending'")))!;
      if(Number(waiting.n)>=MAX_PENDING) return "full";
      const added=yield* one(sql(`INSERT INTO @.access_people(email,name,reason,status,project_limit,created_at) VALUES(?,?,?,'pending',?,?)
        ON CONFLICT(email) DO NOTHING RETURNING email`,email,name,reason,PROJECT_LIMIT,timestamp()));
      return added?"new":"known";
    })(),true),
    people:()=>run((function*():Steps<AccessPerson[]>{
      const found=yield* rows<{email:string;name:string;reason:string;status:AccessPerson["status"];project_limit:unknown;created_at:string;projects:unknown;used:unknown;signed:unknown}>(sql(`
        SELECT x.email,x.name,x.reason,x.status,x.project_limit,x.created_at,
          (SELECT count(*) FROM @.projects p JOIN @.members m ON m.id=p.owner_member_id JOIN @.google_accounts g ON g.member_id=m.id WHERE lower(m.email)=x.email) AS projects,
          (SELECT coalesce(sum(d.used),0) FROM @.ai_daily d JOIN @.members m ON m.id=d.account_id WHERE lower(m.email)=x.email AND d.day=?) AS used,
          (SELECT count(*) FROM @.members m JOIN @.google_accounts g ON g.member_id=m.id WHERE lower(m.email)=x.email) AS signed
        FROM @.access_people x ORDER BY x.created_at DESC,x.email LIMIT 1000`,today()));
      return found.map(p=>({email:p.email,name:p.name,reason:p.reason,status:p.status,projectLimit:Number(p.project_limit),
        createdAt:p.created_at,projects:Number(p.projects),aiToday:Number(p.used),signedIn:Number(p.signed)>0}));
    })()),
    /** Everything the admin has not answered yet. */
    waiting:()=>run((function*():Steps<number>{
      return Number((yield* one<{n:unknown}>(sql(`SELECT (SELECT count(*) FROM @.access_people WHERE status='pending')
        +(SELECT count(*) FROM @.site_questions WHERE answered_at IS NULL) AS n`)))!.n);
    })()),
    askQuestion:(name:string,email:string,message:string)=>run((function*():Steps<boolean>{
      const open=(yield* one<{n:unknown}>(sql("SELECT count(*) AS n FROM @.site_questions WHERE answered_at IS NULL")))!;
      if(Number(open.n)>=MAX_PENDING) return false;
      yield sql("INSERT INTO @.site_questions(ref,name,email,message,created_at) VALUES(?,?,?,?,?)",crypto.randomUUID(),name,email,message,timestamp());
      return true;
    })(),true),
    questions:()=>run((function*():Steps<SiteQuestion[]>{
      const found=yield* rows<{ref:string;name:string;email:string;message:string;created_at:string}>(sql(
        "SELECT ref,name,email,message,created_at FROM @.site_questions WHERE answered_at IS NULL ORDER BY created_at DESC,ref"));
      return found.map(({ref,created_at,...q})=>({...q,id:ref,createdAt:created_at}));
    })()),
    answered:(question:string)=>run((function*():Steps<boolean>{
      return !!(yield* one(sql("UPDATE @.site_questions SET answered_at=? WHERE ref=? AND answered_at IS NULL RETURNING ref",timestamp(),question)));
    })(),true),
    decide:(email:string,status:"accepted"|"declined"|"removed")=>run((function*():Steps<boolean>{
      return !!(yield* one(sql("UPDATE @.access_people SET status=?,decided_at=? WHERE email=? RETURNING email",status,timestamp(),email)));
    })(),true),
    /** The admin lets someone in who never asked. */
    add:(email:string)=>run((function*():Steps<void>{
      yield sql(`INSERT INTO @.access_people(email,name,reason,status,project_limit,created_at,decided_at) VALUES(?,?,'Added by you','accepted',?,?,?)
        ON CONFLICT(email) DO UPDATE SET status='accepted',decided_at=excluded.decided_at`,email,email.split("@")[0],PROJECT_LIMIT,timestamp(),timestamp());
    })(),true),
    limit:(email:string,projects:number)=>run((function*():Steps<boolean>{
      return !!(yield* one(sql("UPDATE @.access_people SET project_limit=? WHERE email=? RETURNING email",projects,email)));
    })(),true),
    /** Room for one more project. The admin has no row, so the default does not apply to them. */
    mayAddProject:(email:string,team:number)=>run((function*():Steps<{room:boolean;limit:number}>{
      const row=yield* one<{project_limit:unknown}>(sql("SELECT project_limit FROM @.access_people WHERE email=?",email));
      const made=(yield* one<{n:unknown}>(sql("SELECT count(*) AS n FROM @.projects WHERE team_id=?",team)))!;
      const limit=Number(row?.project_limit??PROJECT_LIMIT);
      return {room:Number(made.n)<limit,limit};
    })()),
    /** Takes from today's allowance in one step, so parallel requests cannot go past it. */
    spend:(account:number,cost:number,limit:number)=>run((function*():Steps<boolean>{
      if(cost>limit) return false;
      return !!(yield* one(sql(`INSERT INTO @.ai_daily(account_id,day,used) VALUES(?,?,?)
        ON CONFLICT(account_id,day) DO UPDATE SET used=ai_daily.used+excluded.used WHERE ai_daily.used+excluded.used<=? RETURNING used`,account,today(),cost,limit)));
    })(),true),

    sample:()=>run((function*():Steps<number|undefined>{
      return (yield* one<{project_id:number}>(sql("SELECT project_id FROM @.shared_sample WHERE ready=1")))?.project_id;
    })()),
    /** Lets one accepted person look around the sample as a guest. */
    enterSample:(member:number)=>run((function*():Steps<number|undefined>{
      const project=yield* one<{id:number;team_id:number}>(sql("SELECT p.id,p.team_id FROM @.projects p JOIN @.shared_sample s ON s.project_id=p.id WHERE s.ready=1"));
      const person=yield* one<{id:number;name:string;email:string|null}>(sql(`SELECT m.id,m.name,m.email FROM @.members m JOIN @.google_accounts g ON g.member_id=m.id WHERE m.id=${ACCOUNT}`,member,member));
      if(!project || !person) return;
      let guest=(yield* one<{member_id:number}>(sql("SELECT member_id FROM @.guest_members WHERE team_id=? AND account_id=?",project.team_id,person.id)))?.member_id;
      if(!guest){
        guest=(yield* one<{id:number}>(sql("INSERT INTO @.members(team_id,name,email,role,created_at) VALUES(?,?,?,'Member',?) RETURNING id",
          project.team_id,person.name,person.email,timestamp())))!.id;
        yield sql("INSERT INTO @.guest_members(member_id,account_id,team_id) VALUES(?,?,?)",guest,person.id,project.team_id);
      }
      yield sql("INSERT INTO @.project_access(project_id,member_id,joined_at) VALUES(?,?,?) ON CONFLICT(project_id,member_id) DO NOTHING",project.id,guest,timestamp());
      return project.id;
    })(),true),
    /** Makes the empty sample project once. Its owner is Tacit, which nobody can sign in as. */
    prepareSample:(name:string)=>run((function*():Steps<{project:number;ready:boolean}>{
      const found=yield* one<{project_id:number;ready:unknown}>(sql("SELECT project_id,ready FROM @.shared_sample"));
      if(found) return {project:found.project_id,ready:Number(found.ready)===1};
      const team=(yield* one<{id:number}>(sql("INSERT INTO @.teams(name,created_at) VALUES('Tacit',?) RETURNING id",timestamp())))!.id;
      const owner=(yield* one<{id:number}>(sql("INSERT INTO @.members(team_id,name,role,created_at) VALUES(?,'Tacit','Admin',?) RETURNING id",team,timestamp())))!.id;
      const project=(yield* one<{id:number}>(sql("INSERT INTO @.projects(team_id,name,owner_member_id,created_at) VALUES(?,?,?,?) RETURNING id",team,name,owner,timestamp())))!.id;
      yield sql("INSERT INTO @.shared_sample(only_one,project_id,ready) VALUES(1,?,0)",project);
      return {project,ready:false};
    })(),true),
    /** Finished example reviews. They are data, so nothing ever runs. */
    finishSample:(project:number,reviews:{name:string;config:object;result:object;finishedAt:string}[])=>run((function*():Steps<void>{
      yield sql("DELETE FROM @.agent_runs WHERE agent_id IN (SELECT id FROM @.agents WHERE project_id=?)",project);
      yield sql("DELETE FROM @.agents WHERE project_id=?",project);
      for(const review of reviews){
        const agent=(yield* one<{id:number}>(sql("INSERT INTO @.agents(project_id,type,name,config,enabled,created_at) VALUES(?,'pr_quality',?,?,0,?) RETURNING id",
          project,review.name,JSON.stringify(review.config),review.finishedAt)))!.id;
        yield sql("INSERT INTO @.agent_runs(agent_id,status,trigger,input,started_at,finished_at,log,result) VALUES(?,'done','manual',?,?,?,?,?)",
          agent,JSON.stringify(review.config),review.finishedAt,review.finishedAt,"Example review. It was written for this sample.\n",JSON.stringify(review.result));
      }
      yield sql("UPDATE @.shared_sample SET ready=1 WHERE project_id=?",project);
    })(),true),
  };
}
