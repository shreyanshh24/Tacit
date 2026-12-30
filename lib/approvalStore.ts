import {id} from "./database";
import {sql,type Steps} from "./sqlDriver";
import {rows,timestamp,type Execute} from "./operationDriver";
import {memberLock} from "./decisionVersions";
import {proposalPayloads} from "./agents/scrumProposals";
import type {Candidate} from "./agents/testOutcomes";

type Action="approve"|"reject";
type Review={status:number;error?:string;decisionId?:number|null};
export type Outcome={run_id:number;ticket:string;branch:string;repo:string;recorded_at:string;verdict:string;assertions:string;commit_sha:string|null};
type Proposal={id:number;run_id:number;payload:string;created_at:string;filename:string;transcript:string};

export function* addOutcome(project:number,run:number,c:Candidate):Steps<void>{
  const [stored]=yield sql(`INSERT INTO @.test_outcomes(project_id,run_id,ticket,branch,repo,command,verdict,assertions,commit_sha)
    SELECT a.project_id,r.id,?,?,?,?,?,?,? FROM @.agent_runs r JOIN @.agents a ON a.id=r.agent_id
    WHERE a.project_id=? AND r.id=? AND a.type='tester' RETURNING run_id`,
    c.ticket,c.branch,c.repo,c.command,c.verdict,JSON.stringify(c.tests),c.commit??null,id(project),id(run));
  if(!stored) throw Error("Invalid evidence run");
}

export function approvalOperations<A extends boolean>(exec:Execute<A>,pg:boolean){
  const owned="JOIN @.agent_runs r ON r.id=o.run_id JOIN @.agents a ON a.id=r.agent_id AND a.project_id=o.project_id";
  return {
    outcomes:(p:number)=>exec(rows<Outcome>(sql(`SELECT o.*,m.name AS reviewer FROM @.test_outcomes o ${owned}
      JOIN @.projects p ON p.id=o.project_id LEFT JOIN @.members m ON m.id=o.reviewed_by AND m.team_id=p.team_id
      WHERE o.project_id=? AND o.status IN ('pending','approved') ORDER BY o.status DESC,o.run_id DESC`,id(p)))),
    approved:(p:number,tickets:string[])=>exec(rows<Outcome>(sql(`SELECT o.run_id,o.ticket,o.branch,o.repo,o.recorded_at,o.verdict,o.assertions,o.commit_sha
      FROM @.test_outcomes o ${owned} WHERE o.project_id=? AND o.status='approved'
      AND o.ticket ${pg?"=ANY(?::text[])":"IN (SELECT value FROM json_each(?))"} ORDER BY o.run_id DESC LIMIT 3`,
      id(p),pg?tickets:JSON.stringify(tickets)))),
    reviewTest(p:number,member:number,run:number,action:Action){
      return exec((function*():Steps<number>{
        if(!(yield memberLock(p,member,pg)).length) return 403;
        const [record]=yield sql(`SELECT o.status FROM @.test_outcomes o ${owned} WHERE o.project_id=? AND o.run_id=?`,p,id(run));
        if(!record) return 404;
        const updated=yield sql(`UPDATE @.test_outcomes SET status=?,reviewed_by=?,reviewed_at=?
          WHERE project_id=? AND run_id=? AND status='pending' RETURNING run_id`,
          action==="approve"?"approved":"rejected",member,timestamp(),p,run);
        return updated.length?200:409;
      })(),true);
    },
    proposals:(p:number)=>exec(rows<Proposal>(sql(`SELECT o.id,o.run_id,o.created_at,o.payload,e.filename,e.transcript
      FROM @.scrum_proposals o ${owned} JOIN @.scrum_evidence e ON e.run_id=o.run_id
      WHERE o.project_id=? AND o.status='pending' ORDER BY o.id DESC`,id(p)))),
    queue(p:number,run:number,transcript:{name:string;text:string},keys:string[],suggestions:unknown){
      const proposals=proposalPayloads(transcript,keys,suggestions);
      return exec((function*():Steps<string[]>{
        const titles:string[]=[];
        if(!proposals.length) return titles;
        const [valid]=yield sql(`SELECT r.id FROM @.agent_runs r JOIN @.agents a ON a.id=r.agent_id
          WHERE a.project_id=? AND r.id=? AND a.type='scrum' AND r.status='running'`,id(p),id(run));
        if(!valid) throw Error("Invalid Scrum run");
        yield sql("INSERT INTO @.scrum_evidence(run_id,filename,transcript) VALUES(?,?,?) ON CONFLICT(run_id) DO NOTHING",run,transcript.name,transcript.text);
        for(const {title,payload,fingerprint} of proposals){
          const saved=yield sql(`INSERT INTO @.scrum_proposals(project_id,run_id,fingerprint,payload)
            SELECT ?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM @.decisions WHERE project_id=? AND title=?)
            ON CONFLICT(project_id,fingerprint) DO NOTHING RETURNING id`,p,run,fingerprint,payload,p,title);
          if(saved.length) titles.push(title);
        }
        if(!titles.length) yield sql("DELETE FROM @.scrum_evidence WHERE run_id=? AND NOT EXISTS(SELECT 1 FROM @.scrum_proposals WHERE run_id=?)",run,run);
        return titles;
      })(),true);
    },
    review(p:number,member:number,key:number,action:Action){
      return exec((function*():Steps<Review>{
        if(!(yield memberLock(p,member,pg)).length) return {status:403,error:"Invalid reviewer."};
        const [row]=yield sql(`SELECT o.status,o.payload,o.created_at FROM @.scrum_proposals o ${owned}
          WHERE o.project_id=? AND o.id=?`,p,id(key));
        if(!row) return {status:404,error:"Proposal not found."};
        if(row.status!=="pending") return {status:409,error:"Already reviewed."};
        let decisionId=null;
        if(action==="approve"){
          const d=JSON.parse(String(row.payload));
          if((yield sql("SELECT 1 FROM @.decisions WHERE project_id=? AND title=?",p,d.title)).length)
            return {status:409,error:"A decision with this title already exists. Check the log before rejecting this proposal."};
          const [decision]=yield sql(`INSERT INTO @.decisions(project_id,title,decision,reasoning,outcome,alternatives,people,source_ids,ts)
            VALUES(?,?,?,?,?,?,?,?,?) RETURNING id`,p,d.title,d.decision,d.reasoning,d.outcome,JSON.stringify(d.alternatives),
            JSON.stringify(d.people),JSON.stringify(d.sources),String(row.created_at).slice(0,10));
          decisionId=id(decision.id);
          if(pg) for(const source of d.sources){
            const ticket=String(source).toUpperCase();
            if(/^[A-Z][A-Z0-9_]*-[1-9][0-9]*$/.test(ticket))
              yield sql("INSERT INTO @.decision_ticket_links(project_id,ticket,decision_id) VALUES(?,?,?) ON CONFLICT DO NOTHING",p,ticket,decisionId);
          }
        }
        const updated=yield sql(`UPDATE @.scrum_proposals SET status=?,reviewed_by=?,reviewed_at=?,decision_id=?
          WHERE project_id=? AND id=? AND status='pending' RETURNING id`,action==="approve"?"approved":"rejected",member,timestamp(),decisionId,p,key);
        if(!updated.length) throw Error("Proposal changed during review");
        return {status:200,decisionId};
      })(),true);
    },
  };
}
