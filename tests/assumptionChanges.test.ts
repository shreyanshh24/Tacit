import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { openSqliteFixture } from "./sqliteFixture";

const { db, close } = openSqliteFixture();
after(close);
db.exec("INSERT INTO teams(id,name) VALUES(1,'T'); INSERT INTO members(id,team_id,name) VALUES(7,1,'Alex'); INSERT INTO projects(id,team_id,name) VALUES(100,1,'A'),(101,1,'B')");
const session = { projectId: 100, memberId: 7, teamId: 1 };
mock.module("../lib/session", { namedExports: { getSession: async () => session } });
let text = "Free delivery still applies";
mock.module("../lib/gemini", { namedExports: {
  generateJSON: async () => ({ assumptions: [{ text, risk: "high" }] }),
  friendlyGeminiError: String,
} });

async function capture(plan: string) {
  const api = await import("../app/api/assumptions/route");
  const res = await api.POST(new Request("http://localhost/api/assumptions", {
    method: "POST", body: JSON.stringify({ plan, projectId: 101 }),
  }));
  assert.equal(res.status, 200);
}

async function warnings() {
  const api = await import("../app/api/decisions/route");
  const { decisions } = await (await api.GET()).json();
  return decisions.flatMap((d: { id: number; assumptionWarnings?: object[] }) =>
    (d.assumptionWarnings ?? []).map(w => ({ current: d.id, ...w })));
}

test("only a changed dependency flags the original assumption on the latest version", async () => {
  const { supersedeDecision } = await import("../lib/decisionVersions");
  db.exec(`INSERT INTO decisions(id,project_id,decision,source_ids) VALUES
    (1,100,'Free','["PAY-4"]'),(2,101,'Foreign','["PAY-4"]'),(3,100,'Other','["PAY-40"]');
    INSERT INTO documents(project_id,source,source_id,content) VALUES
    (100,'jira','PAY-7','checkout'),(100,'jira','PAY-4','shipping');
    INSERT INTO jira_ticket_links VALUES(100,'PAY-4','PAY-7');`);
  await capture("Launch pay-7");
  text = "PAY-4 direct";
  await capture("PAY-4 and PAY-40");
  text = "Ambiguous";
  await capture("PAY-4 and PAY-40");
  db.exec("UPDATE assumptions SET validated=1");
  const saved = db.prepare("SELECT * FROM assumptions").all();
  const revise = (id:number, project=100) => {
    const result = supersedeDecision(db,project,7,{id,text:"Revised "+id,reason:"Policy change"});
    assert.equal(result.status,201);
    return result.decisionId!;
  };
  revise(2,101);
  revise(3);
  assert.deepEqual(await warnings(), []);
  const second = revise(1);
  const expected = (current:number) => [
    {current, assumptionId:1, text:"Free delivery still applies", ticket:"PAY-7", via:"PAY-4", originalId:1, resolution:null},
    {current, assumptionId:2, text:"PAY-4 direct", ticket:"PAY-4", via:null, originalId:1, resolution:null},
  ];
  assert.deepEqual(await warnings(), expected(second));
  assert.deepEqual(db.prepare("SELECT * FROM assumptions").all(), saved);
  const third = revise(second);
  assert.deepEqual(await warnings(), expected(third));
  session.projectId = 101;
  assert.deepEqual(await warnings(), []);
  session.projectId = 100;
  db.exec("DELETE FROM jira_ticket_links");
  assert.deepEqual(await warnings(), expected(third).slice(1));
});

test("plans are owned by the session project", async () => {
  await capture("OPS-99");
  assert.equal(db.prepare("SELECT project_id FROM plans ORDER BY id DESC LIMIT 1").pluck().get(),100);
});


test("two paths give one warning and removing one keeps the remaining path", async () => {
  const { supersedeDecision } = await import("../lib/decisionVersions");
  db.exec(`INSERT INTO decisions(id,project_id,decision,source_ids) VALUES(90,100,'Limit','["OPS-3"]');
    INSERT INTO documents(project_id,source,source_id,content) VALUES
    (100,'jira','OPS-1','one'),(100,'jira','OPS-2','two'),(100,'jira','OPS-3','three');
    INSERT INTO jira_ticket_links VALUES(100,'OPS-1','OPS-3'),(100,'OPS-2','OPS-3');`);
  text = "OPS-1 and OPS-2 share a limit";
  await capture(text);
  const revision = supersedeDecision(db,100,7,{id:90,text:"Higher limit",reason:"Capacity"});
  const paths = async () => (await warnings()).filter((w:{current:number}) =>
    w.current === revision.decisionId).map((w:{ticket:string}) => w.ticket);
  assert.deepEqual(await paths(), ["OPS-1"]);
  db.exec("DELETE FROM jira_ticket_links WHERE ticket='OPS-1'");
  assert.deepEqual(await paths(), ["OPS-2"]);
});
