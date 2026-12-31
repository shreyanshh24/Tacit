import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { openSqliteFixture } from "./sqliteFixture";

// Open the DB fixture before any application module is imported, then make
// embeddings deterministic so retrieval is exercised without the MiniLM model.
const { db, close } = openSqliteFixture();
db.exec("INSERT INTO teams(id,name) VALUES(1,'A'); INSERT INTO members(id,team_id,name) VALUES(7,1,'Test'); INSERT INTO projects(id,team_id,name) VALUES(100,1,'Test')");
after(close);
let reply = "";
mock.module("../lib/llm", {namedExports:{
  chatBudget: () => undefined,
  friendlyError: String,
  generateJSON: async () => ({}),
  streamText: async function* () {
    yield reply.slice(0,-4);
    yield reply.slice(-4);
  },
}});
mock.module("../lib/embeddings", {
  namedExports: {
    embed: async () => [1, 0],
    warmEmbeddings: async () => {},
    encodeEmbedding: (v: number[]) => Buffer.from(Float32Array.from(v).buffer),
    decodeEmbedding: (value: unknown) => {
      if (value == null) return null;
      if (typeof value === "string") {
        try { const a = JSON.parse(value); return Array.isArray(a) ? a : null; } catch { return null; }
      }
      if (value instanceof Uint8Array) return Array.from(new Float32Array(value.buffer, value.byteOffset, value.byteLength / 4));
      return null;
    },
  },
});

// A decision (V1 "retry twice") is superseded by V2 ("retry once"). Both source
// documents remain active and equally embedded, so vector search returns both.
function seed() {
  db.exec(`
    DELETE FROM documents; DELETE FROM decisions; DELETE FROM decision_versions;
    INSERT INTO documents(id,source,source_id,title,content,embedding,project_id) VALUES
      (10,'upload','UPLOAD-3','Retry policy','Retry failed payments twice.','[1,0]',100),
      (11,'upload','UPLOAD-4','Retry policy update','Retry failed payments once.','[1,0]',100);
    INSERT INTO decisions(id,project_id,title,decision,source_ids,source_document_id,ts) VALUES
      (4,100,'Payment retries','Retry failed payments twice','["PAY-4"]',10,'2026-12-01'),
      (5,100,'Payment retries','Retry failed payments once','["PAY-4"]',11,'2026-12-20');
    INSERT INTO decision_versions(project_id,previous_id,decision_id,version,changed_by,reason)
      VALUES (100,4,5,2,7,'Policy change: one retry');
  `);
}

test("Chat memory flags a source that backs a superseded decision and names the current one", async () => {
  seed();
  const { runMemory } = await import("../lib/handlers");
  const result = await runMemory("what is the payment retry policy?", {
    projectId: 100,
    memberId: 7,
  } as unknown as Awaited<ReturnType<typeof import("../lib/session").getSession>>);

  const byDoc = new Map((result.sources ?? []).map((s) => [s.document_id, s]));
  const stale = byDoc.get(10);
  const current = byDoc.get(11);
  assert.ok(stale, "superseded source UPLOAD-3 should be retrieved");
  assert.ok(current, "current source UPLOAD-4 should be retrieved");

  // The stale source must be marked, and point at the current decision (#5).
  assert.equal(stale!.superseded, true);
  assert.equal(stale!.current_decision_id, 5);
  // The current source must not be marked stale.
  assert.notEqual(current!.superseded, true);

  // The prompt the model sees must flag the stale source and name the live rule,
  // so Chat cannot present "retry twice" as the current policy.
  assert.match(result.prompt ?? "", /SUPERSEDED/);
  assert.match(result.prompt ?? "", /Retry failed payments once/);
});


test("a 'why did it change' question surfaces the recorded change reason", async () => {
  seed();
  const { runMemory } = await import("../lib/handlers");
  const result = await runMemory("why did the payment retry policy change?", {
    projectId: 100,
    memberId: 7,
  } as unknown as Awaited<ReturnType<typeof import("../lib/session").getSession>>);
  assert.match(result.prompt ?? "", /WHY IT CHANGED/);
  assert.match(result.prompt ?? "", /Policy change: one retry/);
  assert.match(result.prompt ?? "", /Retry failed payments once/);
});

test("a 'what was the previous policy' question frames the old source as the former rule", async () => {
  seed();
  const { runMemory } = await import("../lib/handlers");
  const result = await runMemory("what was the previous payment retry policy?", {
    projectId: 100,
    memberId: 7,
  } as unknown as Awaited<ReturnType<typeof import("../lib/session").getSession>>);
  assert.match(result.prompt ?? "", /FORMER RULE/);
  assert.match(result.prompt ?? "", /Retry failed payments once/);
});

async function currentPolicy() {
  const { runMemory } = await import("../lib/handlers");
  return runMemory("what is the current policy?", { projectId: 100, memberId: 7 } as Parameters<typeof runMemory>[1]);
}

test("a single note can have multiple independently superseded rules", async () => {
  seed();
  db.exec("INSERT INTO decisions(id,project_id,title,decision,source_document_id) VALUES (6,100,'Fees','Three percent',10),(7,100,'Fees','Four percent',NULL); INSERT INTO decision_versions(project_id,previous_id,decision_id,version,changed_by,reason) VALUES(100,6,7,2,7,'fee change')");
  const result = await currentPolicy();
  assert.match(result.prompt!, /Four percent/);
  assert.match(result.prompt!, /#5/);
  assert.deepEqual(result.sources?.find(s => s.document_id === 10)?.current_decision_ids, [5,7]);
});

test("quarantining the successor hides it without reviving the old policy", async () => {
  seed();
  db.exec("UPDATE documents SET quarantined_at=CURRENT_TIMESTAMP WHERE id=11");
  const result = await currentPolicy();
  assert.doesNotMatch(result.prompt!, /once|one retry/i);
  assert.match(result.prompt!, /current rule is unavailable/i);
  assert.equal(result.sources?.find(s => s.document_id === 10)?.superseded, true);
});

test("current evidence outside semantic hits is included and version notes stay outside quoted documents", async () => {
  seed();
  db.exec("UPDATE documents SET embedding=NULL WHERE id=11");
  const result = await currentPolicy();
  assert.ok(result.sources?.some(s=>s.document_id===11 && s.source_id==="UPLOAD-4"));
  assert.match(result.prompt!,/Current decision #5.*UPLOAD-4/);
  const old = result.prompt!.split("[UPLOAD-3] (Retry policy")[1].split("---")[0];
  assert.doesNotMatch(old,/Retry failed payments once/);
});

test("a superseded source snapshot is not replaced by today's file with the same name", async () => {
  seed();
  db.exec("UPDATE documents SET superseded_at=CURRENT_TIMESTAMP WHERE id=11");
  const result = await currentPolicy();
  assert.match(result.prompt!,/no eligible document/i);
  assert.ok(!result.sources?.some(s=>s.document_id===11));
});

test("a stored Chat answer credits both saved versions when describing a change", async () => {
  seed();
  db.exec("UPDATE documents SET content='Retry once because of duplicate charges.' WHERE id=11; UPDATE decision_versions SET reason='Duplicate charges'");
  reply = "Originally we retried twice, but this changed due to duplicate charges [UPLOAD-3].";
  const {startChatTurn} = await import("../lib/chatRunner");
  const turn = await startChatTurn({message:"/memory Why did retries change?",conversationId:null,
    session:{memberId:7,projectId:100,teamId:1}});
  const query = db.prepare("SELECT content,meta,status FROM chat_messages WHERE id=?");
  for (let i=0; i<100; i++) {
    const row = query.get(turn.assistantMessageId) as {content:string; meta:string; status:string};
    if (row.status === "streaming") {
      await new Promise(resolve=>setTimeout(resolve,10));
      continue;
    }
    assert.equal(row.status,"done");
    assert.equal(row.content,reply.replace("[UPLOAD-3]","[UPLOAD-3, UPLOAD-4]"));
    assert.deepEqual(JSON.parse(row.meta).sources.map((s:{document_id:number})=>s.document_id).sort(),[10,11]);
    return;
  }
  assert.fail("Answer was never saved");
});
