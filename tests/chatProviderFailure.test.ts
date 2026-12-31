import { after, mock, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { openSqliteFixture } from "./sqliteFixture";

const {db,close}=openSqliteFixture();
db.exec("INSERT INTO teams(id,name) VALUES(1,'A'); INSERT INTO members(id,team_id,name) VALUES(1,1,'Test'); INSERT INTO projects(id,team_id,name) VALUES(1,1,'Test')");
after(close);
process.env.LLM_PROVIDER="claude";
mock.module("child_process", {namedExports:{spawn:()=>{
  const stdout = new EventEmitter();
  const child = Object.assign(new EventEmitter(), {
    stdin:{write(){}, end(){
      setImmediate(()=>{
        stdout.emit("data",JSON.stringify({type:"assistant",error:"authentication_failed",
          message:{content:[{type:"text",text:"Failed to authenticate: OAuth session expired and could not be refreshed"}]}})+"\n");
        child.emit("close",1);
      });
    }},stdout,stderr:new EventEmitter(),
  });
  return child;
}}});
test("expired Claude authentication is a recoverable error, never a successful answer", async()=>{
  const {startChatTurn}=await import("../lib/chatRunner");
  const turn=await startChatTurn({conversationId:null,message:"hello",forcedMode:"smalltalk",
    session:{teamId:1,memberId:1,projectId:1}});
  const read=db.prepare("SELECT content,status FROM chat_messages WHERE id=?");
  for(let i=0;i<100;i++){
    const row=read.get(turn.assistantMessageId) as {status:string;content:string};
    if(row.status!=="streaming"){
      assert.equal(row.status,"error");
      assert.match(row.content,/claude auth login/i);
      assert.doesNotMatch(row.content,/claude exited|Failed to authenticate/i);
      return;
    }
    await delay(10);
  }
  assert.fail("Chat stayed in the streaming state");
});
