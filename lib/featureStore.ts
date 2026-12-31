import type {Database} from "better-sqlite3";
import type {TeamRow,MemberRow} from "./db";
import type {PgExecutor} from "./database";
import type {LogActivityOpts} from "./activity";
import {PROJECT_SUMMARY_COLUMNS} from "./projectSummary";
import {sql,type Transaction,type Row} from "./sqlDriver";
import {one,rows,timestamp,syncOperations,asyncOperations,type Execute} from "./operationDriver";
import {removeRecord} from "./deletionSafety";
import {documentSync} from "./documentSyncStore";
import {reviews} from "./needsReview";
import {JOB,OPENS} from "./projectAccess";

export const sqliteFeatures=(db:Database)=>features(syncOperations(db),false);
export const postgresFeatures=(pg:PgExecutor,tx?:Transaction)=>features(asyncOperations(pg,tx),true);

type Actor={teamId:number|null;memberId:number|null;projectId:number|null};
function features<A extends boolean>(run:Execute<A>,pg:boolean){
  const lock=pg?" FOR UPDATE":"";
  const tags=`SELECT t.activity_id,t.member_id,m.name AS member_name,coalesce(${JOB},m.role) AS member_role
    FROM @.activity_tags t JOIN @.activities a ON a.id=t.activity_id
    JOIN @.members m ON m.id=t.member_id AND m.team_id=a.team_id WHERE a.team_id=?`;
  const comments=`SELECT c.*,m.name AS member_name FROM @.comments c
    JOIN @.activities a ON a.id=c.activity_id LEFT JOIN @.members m ON m.id=c.member_id AND m.team_id=a.team_id
    WHERE a.team_id=? AND a.id=?`;
  // A project shares its activity. Questions, pre-mortems and plan checks start
  // in someone's own chat, so only they see those.
  const visible=`a.team_id=? AND (a.project_id=? OR (a.project_id IS NULL AND NOT EXISTS(SELECT 1 FROM @.guest_members g WHERE g.member_id=?)))
    AND (a.type NOT IN ('memory','assumptions','foresight') OR a.member_id=?)`;
  const viewer=(s:Actor)=>[s.teamId,s.projectId,s.memberId,s.memberId];
  return {
    ...documentSync(run,pg),...reviews(run,pg),
    teams:()=>run(rows<TeamRow>(sql("SELECT * FROM @.teams ORDER BY lower(name),id"))),
    createTeam:(name:string)=>run((function*(){
      return (yield* one<TeamRow>(sql("INSERT INTO @.teams(name,created_at) VALUES(?,?) RETURNING *",name,timestamp())))!;
    })(),true),
    members:(team:number)=>run(rows<MemberRow>(sql("SELECT * FROM @.members WHERE team_id=? ORDER BY created_at ASC NULLS FIRST,id",team))),
    addMember:(team:number,name:string,email:string|null,role:string)=>run((function*(){
      if(!(yield* one(sql("SELECT id FROM @.teams WHERE id=?"+lock,team)))) return;
      const existing=yield* one(sql("SELECT 1 FROM @.members WHERE team_id=? LIMIT 1",team));
      return yield* one<MemberRow>(sql("INSERT INTO @.members(team_id,name,email,role,created_at) VALUES(?,?,?,?,?) RETURNING *",
        team,name,email,existing?role:"Admin",timestamp()));
    })(),true),
    owns:(s:Actor)=>run((function*(){
      return !!(yield* one(sql("SELECT 1 FROM @.projects WHERE id=? AND team_id=? AND owner_member_id=?",s.projectId,s.teamId,s.memberId)));
    })()),
    sample:(team:number,member:number,name:string)=>run((function*(){
      if(!(yield* one(sql("SELECT id FROM @.teams WHERE id=?"+lock,team))) ||
         !(yield* one(sql("SELECT id FROM @.members WHERE id=? AND team_id=?",member,team)))) throw Error("Invalid membership");
      const found=yield* one<{id:number}>(sql(`SELECT ${PROJECT_SUMMARY_COLUMNS} FROM @.projects WHERE team_id=? AND name=? ORDER BY id LIMIT 1`,team,name));
      if(found) return found;
      return (yield* one<{id:number}>(sql(`INSERT INTO @.projects(team_id,name,owner_member_id,created_at)
        VALUES(?,?,?,?) RETURNING ${PROJECT_SUMMARY_COLUMNS}`,team,name,member,timestamp())))!;
    })(),true),
    remove:(kind:"member"|"project"|"team",target:number,team:number|null,actor:number|null)=>
      run(removeRecord(kind,target,team,actor,pg),true),
    log:(s:Actor,o:LogActivityOpts)=>run((function*(){
      const row=yield* one<{id:number}>(sql(`INSERT INTO @.activities(team_id,project_id,member_id,type,title,detail,ref)
        VALUES(?,?,?,?,?,?,?) RETURNING id`,s.teamId,s.projectId,s.memberId,o.type,o.title??null,o.detail??null,o.ref??null));
      return row!.id;
    })(),true),
    access:(s:Actor,id:number)=>run((function*(){
      return !!(yield* one(sql(`SELECT 1 FROM @.activities a WHERE ${visible} AND a.id=?`,...viewer(s),id)));
    })()),
    feed:(s:Actor)=>run((function*(){
      const feed=yield* rows<Row>(sql(`SELECT a.*,m.name AS member_name,
        (SELECT count(*) FROM @.comments c WHERE c.activity_id=a.id) AS comment_count
        FROM @.activities a LEFT JOIN @.members m ON m.id=a.member_id AND m.team_id=a.team_id
        WHERE ${visible} AND a.type<>'memory' ORDER BY a.id DESC LIMIT 200`,...viewer(s)));
      if(!feed.length) return [];
      const tagged=yield* rows<Row>(sql(tags+` AND a.id IN (${feed.map(()=>"?").join(",")}) ORDER BY t.id`,s.teamId,...feed.map(a=>a.id)));
      return feed.map(a=>({...a,comment_count:Number(a.comment_count),tags:tagged.filter(t=>t.activity_id===a.id)
        .map(t=>({member_id:t.member_id,member_name:t.member_name,member_role:t.member_role}))}));
    })()),
    comments:(team:number,id:number)=>run(rows<Row>(sql(comments+" ORDER BY c.id",team,id))),
    comment:(team:number,id:number,member:number,body:string)=>run((function*(){
      const row=yield* one<{id:number}>(sql(`INSERT INTO @.comments(activity_id,member_id,body)
        SELECT a.id,m.id,? FROM @.activities a JOIN @.members m ON m.team_id=a.team_id
        WHERE a.team_id=? AND a.id=? AND m.id=? RETURNING id`,body,team,id,member));
      if(row) return yield* one<Row>(sql(comments+" AND c.id=?",team,id,row.id));
    })(),true),
    tags:(team:number,id:number,action:"add"|"delete"|"read",member?:number)=>run((function*(){
      if(action==="add"){
        if(!(yield* one(sql(`SELECT 1 FROM @.activities a JOIN @.projects p ON p.id=a.project_id JOIN @.members m ON ${OPENS}
          WHERE m.id=? AND a.id=? AND a.team_id=?`,member,id,team)))) return null;
        yield sql(`INSERT INTO @.activity_tags(activity_id,member_id)
          SELECT id,? FROM @.activities WHERE id=? AND team_id=? ON CONFLICT(activity_id,member_id) DO NOTHING`,member,id,team);
      }else if(action==="delete"){
        yield sql("DELETE FROM @.activity_tags WHERE member_id=? AND activity_id IN (SELECT id FROM @.activities WHERE id=? AND team_id=?)",member,id,team);
      }
      return (yield* rows<Row>(sql(tags+" AND a.id=? ORDER BY t.id",team,id)))
        .map(t=>({member_id:t.member_id,member_name:t.member_name,member_role:t.member_role}));
    })(),action!=="read"),
  };
}
