import {createHash} from "node:crypto";
export async function seed(query,token){
await query(`
 INSERT INTO teams(id,name) VALUES(1,'Test team'),(2,'Asha');
 INSERT INTO members(id,team_id,name,role) VALUES(1,1,'Taylor','Admin');
 INSERT INTO members(id,team_id,name,email,role) VALUES(2,2,'asha','asha@example.com','Member');
 INSERT INTO google_accounts VALUES('fixture',1,1),('asha',2,1);
 INSERT INTO profiles VALUES(1,'Project Manager');
 INSERT INTO projects(id,team_id,name,owner_member_id) VALUES(1,1,'Browser Lab',1),(2,1,'Sibling',1);
 INSERT INTO agents(id,project_id,type,name,config,enabled) VALUES
 (1,1,'pr_quality','Quality fixture','{}',0),(2,2,'tester','Hidden fixture','{}',0);
 INSERT INTO agent_runs(id,agent_id,status,log,result) VALUES(1,1,'done','',
 '{"summary":"Review complete","tests":{"runner":"Jest","files":["checkout.test.js"],"passed":3,"failed":1,"failures":["Payment boundary"]}}');
 INSERT INTO chat_conversations(id,project_id,member_id,title) VALUES(1,1,1,'Saved review');
 INSERT INTO chat_messages(conversation_id,role,content,meta) VALUES
 (1,'assistant','Saved answer','{"cards":{"type":"assumptions","items":[null,{"text":"Valid assumption","risk":"high"}]}}');
`);
await query("INSERT INTO auth_sessions VALUES(?,1,1,?)",[createHash("sha256").update(token).digest("hex"),Date.now()+3600000]);
await query("INSERT INTO auth_sessions VALUES(?,2,NULL,?)",[createHash("sha256").update(createHash("sha256").update("asha"+token).digest("hex")).digest("hex"),Date.now()+3600000]);
await query("INSERT INTO chat_messages(conversation_id,role,content,meta) VALUES(1,'assistant',?,?)",["Plans [UPLOAD-3, UPLOAD-4]", JSON.stringify({sources:[
    {source_id:"UPLOAD-3",source:"upload",content:"Old plan"},
    {source_id:"UPLOAD-4",source:"upload",content:"New plan"},
  ]} )]);
}
