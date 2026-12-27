import {createRequire} from "node:module";
import {createHash} from "node:crypto";
import {resolve,basename} from "node:path";
if (!process.env.TEST_SESSION || !basename(process.cwd()).startsWith("tacit-browser-")) throw Error("Expected isolated browser workspace");
const {getDb} = createRequire(import.meta.url)(resolve("lib/db.ts"));
const db = getDb();
db.exec(`
 INSERT INTO teams(id,name) VALUES(1,'Test team');
 INSERT INTO members(id,team_id,name,role) VALUES(1,1,'Taylor','Admin');
 INSERT INTO google_accounts VALUES('fixture',1,1);
 INSERT INTO projects(id,team_id,name,owner_member_id) VALUES(1,1,'Browser Lab',1),(2,1,'Sibling',1);
 INSERT INTO agents(id,project_id,type,name,config,enabled) VALUES
 (1,1,'pr_quality','Quality fixture','{}',0),(2,2,'tester','Hidden fixture','{}',0);
 INSERT INTO agent_runs(id,agent_id,status,log,result) VALUES(1,1,'done','',
 '{"summary":"Review complete","tests":{"runner":"Jest","files":["checkout.test.js"],"passed":3,"failed":1,"failures":["Payment boundary"]}}');
 INSERT INTO chat_conversations(id,project_id,member_id,title) VALUES(1,1,1,'Saved review');
 INSERT INTO chat_messages(conversation_id,role,content,meta) VALUES
 (1,'assistant','Saved answer','{"cards":{"type":"assumptions","items":[null,{"text":"Valid assumption","risk":"high"}]}}');
`);
db.prepare("INSERT INTO auth_sessions VALUES(?,1,1,?)")
  .run(createHash("sha256").update(process.env.TEST_SESSION).digest("hex"),Date.now()+3600000);
db.prepare("INSERT INTO chat_messages(conversation_id,role,content,meta) VALUES(1,'assistant',?,?)")
  .run("Plans [UPLOAD-3, UPLOAD-4]", JSON.stringify({sources:[
    {source_id:"UPLOAD-3",source:"upload",content:"Old plan"},
    {source_id:"UPLOAD-4",source:"upload",content:"New plan"},
  ]}));
db.close();
