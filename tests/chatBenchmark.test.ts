import assert from "node:assert/strict";
import test from "node:test";
import {openSqliteFixture} from "./sqliteFixture";

test("chat benchmark sizes count only active project documents and detect a leak or missing source", async () => {
  const {db,close} = openSqliteFixture();
  try {
    const {seedChat,verifyHits} = await import("../scripts/chatBenchmark");
    const {searchWithVector} = await import("../lib/retrieval");
    const records = [[1,0],[0.9,0.1],[0,1]].map((vector,i)=>({text:"note "+i,vector}));
    seedChat(db,100,records);
    assert.equal(db.prepare("SELECT count(*) FROM documents WHERE project_id=1 AND superseded_at IS NULL AND quarantined_at IS NULL").pluck().get(),100);
    const hits = searchWithVector([1,0],8,1);
    verifyHits(hits);
    assert.throws(()=>verifyHits(hits.slice(1)));
    assert.throws(()=>verifyHits([...hits.slice(0,7),{...hits[7],source_id:"FOREIGN"}]));
  } finally { close(); }
});
