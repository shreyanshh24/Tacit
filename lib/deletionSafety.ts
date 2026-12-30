import {sql} from "./sqlDriver";
import {one,rows} from "./operationDriver";
// Run under a write transaction, before deleting anything. The legacy deletion
// routines handle documents, decisions and activity only. Keep the parent
// whenever another feature still needs it for ownership or provenance.
const projectHistory=[
  "decision_versions","agents","chat_conversations","plans","interviews","ai_usage",
  "source_review_acknowledgments","scrum_proposals","test_outcomes",
  "assumption_dependencies","assumption_resolutions",
];
const memberHistory=[
  ["projects","owner_member_id"],["google_accounts","member_id"],
  ["activities","member_id"],["comments","member_id"],["chat_conversations","member_id"],
  ["documents","member_id"],["interviews","answered_by"],["decision_versions","changed_by"],
  ["source_review_acknowledgments","reviewer_id"],["scrum_proposals","reviewed_by"],
  ["test_outcomes","reviewed_by"],["assumption_resolutions","reviewed_by"],
  ["github_attempts","member_id"],["github_projects","member_id"],
];

export function* removeRecord(kind:"team"|"project"|"member",target:number,team:number|null,actor:number|null,pg:boolean){
  const denied={status:403,error:"Only authorized members of this team can delete this record."};
  const conflict={status:409,error:"Cannot delete a record with linked accounts or saved history."};
  const lock=pg?" FOR UPDATE":"";
  if(!actor || !team || (kind==="team" && target!==team)) return denied;
  yield sql("SELECT id FROM @.teams WHERE id=?"+lock,team);
  const me=yield* one<{role:string}>(sql("SELECT role FROM @.members WHERE id=? AND team_id=?"+lock,actor,team));
  if(!me) return denied;
  if(kind==="member"){
    if(actor!==target && me.role!=="Admin") return denied;
    if(!(yield* one(sql("SELECT id FROM @.members WHERE team_id=? AND id=?"+lock,team,target)))) return {status:404,error:"Member not found."};
    for(const [table,column] of memberHistory){
      if(yield* one(sql(`SELECT 1 FROM @.${table} WHERE ${column}=? LIMIT 1`,target))) return conflict;
    }
    yield sql("DELETE FROM @.activity_tags WHERE member_id=?",target);
    yield sql("DELETE FROM @.members WHERE team_id=? AND id=?",team,target);
    return;
  }
  const projects=yield* rows<{id:number;owner_member_id:number|null}>(sql(
    "SELECT id,owner_member_id FROM @.projects WHERE team_id=?"+(kind==="project"?" AND id=?":"")+lock,
    team,...(kind==="project"?[target]:[])));
  if(kind==="project" && !projects.length) return {status:404,error:"Project not found."};
  if(me.role!=="Admin" && (kind==="team" || projects[0].owner_member_id!==actor)) return denied;
  if(kind==="team"){
    for(const table of ["google_accounts","github_attempts"]){
      if(yield* one(sql(`SELECT 1 FROM @.${table} g JOIN @.members m ON m.id=g.member_id WHERE m.team_id=? LIMIT 1`,team))) return conflict;
    }
    for(const table of ["comments","activity_tags"]){
      if(yield* one(sql(`SELECT 1 FROM @.${table} c JOIN @.members m ON m.id=c.member_id LEFT JOIN @.activities a ON a.id=c.activity_id
        WHERE m.team_id=? AND a.team_id IS DISTINCT FROM ? LIMIT 1`,team,team))) return conflict;
    }
  }
  for(const project of projects){
    for(const table of projectHistory){
      if(yield* one(sql(`SELECT 1 FROM @.${table} WHERE project_id=? LIMIT 1`,project.id))) return conflict;
    }
  }
  // All checks precede changes. Delete children before parents on both engines.
  for(const project of projects){
    for(const table of ["github_attempts","decisions","documents"]) yield sql(`DELETE FROM @.${table} WHERE project_id=?`,project.id);
  }
  const filter=kind==="team"?"team_id=?":"project_id=?";
  for(const table of ["comments","activity_tags"]) yield sql(`DELETE FROM @.${table} WHERE activity_id IN (SELECT id FROM @.activities WHERE ${filter})`,target);
  yield sql("DELETE FROM @.activities WHERE "+filter,target);
  if(kind==="team"){
    yield sql("DELETE FROM @.projects WHERE team_id=?",team);
    yield sql("DELETE FROM @.members WHERE team_id=?",team);
    yield sql("DELETE FROM @.teams WHERE id=?",team);
  }else yield sql("DELETE FROM @.projects WHERE id=? AND team_id=?",target,team);
}
