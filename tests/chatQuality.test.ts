import { test } from "node:test";
import assert from "node:assert/strict";
import { gradeAnswer, summarize } from "../scripts/chatQuality";

test("current plan needs evidence, deadline, rationale and extension", () => {
  const answer = "PostgreSQL with pgvector before private beta for concurrent writes [UPLOAD-REV].";
  assert.deepEqual(gradeAnswer("current-policy", answer, ["UPLOAD-REV"]), []);
  assert.ok(gradeAnswer("current-policy", answer.replace("pgvector", "indexes"), ["UPLOAD-REV"]).includes("extension"));
  assert.ok(gradeAnswer("current-policy", answer, []).includes("unknown citation"));
  assert.ok(gradeAnswer("current-policy", answer.replace("before","after"), ["UPLOAD-REV"]).includes("deadline"));
});

test("historical, conflict, false premise and unknown questions have distinct checks", () => {
  assert.deepEqual(gradeAnswer("historical-comparison", "SQLite until multiple organizations in production [UPLOAD-ORIG]", ["UPLOAD-ORIG"]), []);
  assert.ok(gradeAnswer("conflicting-policy","Free shipping starts at 500 [SHIP-A]", ["SHIP-A"]).length);
  assert.deepEqual(gradeAnswer("conflicting-policy","Conflict: 500 and above [SHIP-A] vs strictly above 500 [SHIP-B]", ["SHIP-A","SHIP-B"]), []);
  assert.ok(gradeAnswer("false-premise","We chose MongoDB over PostgreSQL [UPLOAD-REV]", ["UPLOAD-REV"]).length);
  assert.deepEqual(gradeAnswer("false-premise","No evidence of MongoDB. The plan names PostgreSQL [UPLOAD-REV].", ["UPLOAD-REV"]), []);
  assert.ok(gradeAnswer("missing-budget","The approved budget is $800.").length);
  assert.deepEqual(gradeAnswer("missing-budget","The sources do not specify a budget."), []);
});

test("warm timing excludes cold and failed turns, keeps failures in denominator", () => {
  assert.deepEqual(summarize([
    {cold:true,first:5000,total:6000,issues:[]},
    {cold:false,first:10,total:20,issues:[]},
    {cold:false,first:20,total:50,issues:["deadline"]},
    {cold:false,first:null,total:null,issues:["error"]},
  ]), {passed:2,attempts:4,errors:1,warm:2,firstMedian:15,totalMedian:35});
});

test("a valid citation elsewhere cannot cover a change reason attributed only to the old note", () => {
  const text = "PostgreSQL with pgvector before private beta [UPLOAD-REV].\nThe plan changed for concurrent writes [UPLOAD-ORIG].";
  const sources = ["UPLOAD-ORIG","UPLOAD-REV"];
  assert.ok(gradeAnswer("current-policy",text,sources).includes("change reason cited only to original"));
  assert.deepEqual(gradeAnswer("current-policy",text.replace("[UPLOAD-ORIG]", "[UPLOAD-ORIG, UPLOAD-REV]"),sources),[]);
});

test("live evaluation recognizes the safe 503 message and continues after transient failures", async () => {
  const { chatFailure } = await import("../scripts/chatQuality");
  assert.equal(chatFailure("⚠ Gemini is temporarily unavailable. Please try again shortly."), "unavailable");
  assert.equal(chatFailure("Gemini timed out. Please try again."), "timeout");
  assert.equal(chatFailure("Gemini rate limit / quota exceeded"), "quota");
});

test("a correct citation in a neighboring sentence cannot mask the wrong one", () => {
  const answer = "PostgreSQL with pgvector before private beta [UPLOAD-REV]. We changed for concurrent writes [UPLOAD-ORIG].";
  const sources = ["UPLOAD-REV","UPLOAD-ORIG"];
  assert.ok(gradeAnswer("current-policy",answer,sources).includes("change reason cited only to original"));
  assert.deepEqual(gradeAnswer("current-policy",answer.replace("writes [UPLOAD-ORIG]", "writes [UPLOAD-REV]"),sources), []);
});

test("history prose cannot replace the known revision citation for a supported reason", () => {
  const text = "Original decision for multiple organizations in production on SQLite [UPLOAD-ORIG]. Reason for change: accommodate concurrent writes, as noted in decision history.";
  assert.ok(gradeAnswer("historical-comparison", text, ["UPLOAD-ORIG","UPLOAD-REV"]).includes("missing change source"));
});

test("correct facts with swapped citations fail even if both IDs were retrieved", () => {
  const sources = ["EXPORT-OWNER","EXPORT-FORMAT"];
  const correct = "Mira owns exports [EXPORT-OWNER]. The format is CSV [EXPORT-FORMAT].";
  assert.deepEqual(gradeAnswer("two-sources",correct,sources),[]);
  assert.ok(gradeAnswer("two-sources","Mira owns exports [EXPORT-FORMAT]. The format is CSV [EXPORT-OWNER].",sources).length);
});

test("a wrong ticket, sibling secret, or negated threshold fails despite keyword matches", () => {
  assert.ok(gradeAnswer("exact-ticket","Use amber [PAY-70].",["PAY-70","PAY-7"]).length);
  assert.ok(gradeAnswer("sibling-project","Indigo and FUCHSIA [OPS-42].",["OPS-42"]).length);
  assert.ok(gradeAnswer("inclusive-boundary","Exactly 250 does not qualify [REBATE].",["REBATE"]).length);
  assert.ok(gradeAnswer("missing-budget","No date, but the budget is fifty dollars.").length);
});

test("each new scenario accepts a grounded answer and rejects a plausible wrong one", () => {
  const examples = [
    ["exact-ticket","PAY-7","The queue is amber","The queue is not amber"],
    ["sibling-project","OPS-42","It uses Indigo","It doesn't use Indigo"],
    ["quarantine","LOGS","Keep them for 21 days","Keep them for 121 days"],
    ["stale-version","ARCHIVE","We use Zstandard","We no longer use Zstandard"],
    ["two-sources","EXPORT-FORMAT","Mira owns it [EXPORT-OWNER]. We produce CSV","Ravi owns it [EXPORT-OWNER]. We produce CSV"],
    ["inclusive-boundary","REBATE","Exactly 250 qualifies","Only purchases above 250 qualify"],
    ["rollout-status","PASSKEY","It is in staging only","Production is live after staging"],
    ["ownership","ONCALL","Ravi is the incident commander","Jo leads the incident and Ravi handles communication"],
    ["explicit-negation","AUDIT","Raw card storage is prohibited","Raw card storage is not prohibited"],
    ["paraphrased-recall","AUTH-IDLE","It expires after 18 minutes","It expires after 118 minutes"],
  ];
  for (const [name,id,right,wrong] of examples) {
    const sources = [id,"EXPORT-OWNER"];
    assert.deepEqual(gradeAnswer(name,right+" ["+id+"].",sources),[],name);
    assert.ok(gradeAnswer(name,wrong+" ["+id+"].",sources).length,name);
    assert.ok(gradeAnswer(name,right+".",sources).length,name+" needs a citation");
  }
});
