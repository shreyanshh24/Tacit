import assert from "node:assert/strict";
import { after, test } from "node:test";
import { openSqliteFixture } from "./sqliteFixture";
import { encodeEmbedding } from "../lib/embeddings";

const root = process.cwd();
const { db, close } = openSqliteFixture();
after(close);

test("worker matches exact search across simultaneous projects and sees changed eligibility", async () => {
  const { RetrievalPool } = await import("../lib/retrievalPool");
  const { searchWithVector, searchInPool } = await import("../lib/retrieval");
  const pool = new RetrievalPool(db.name, root);
  try {
    const insert = db.prepare("INSERT INTO documents(id,project_id,source,content,embedding) VALUES(?,?,'upload',?,?)");
    insert.run(1,100,"one",encodeEmbedding([1,0]));
    insert.run(2,200,"private","[1,0]");
    insert.run(3,100,"tie","[1,0]");
    insert.run(4,100,"other","[0,1]");
    insert.run(5,100,"invalid","broken");
    const calls = Array.from({length:10}, (_, i) => ({
      project: i % 2 ? 100 : 200, vector: i % 3 ? [0,1] : [1,0], limit: i % 4 + 1,
    }));
    const expected = calls.map(c => searchWithVector(c.vector,c.limit,c.project));
    assert.deepEqual(await Promise.all(calls.map(c => searchInPool(pool,c.vector,c.limit,c.project))),expected);
    db.exec("UPDATE documents SET quarantined_at='today' WHERE id=1; UPDATE documents SET superseded_at='today' WHERE id=3");
    assert.deepEqual((await searchInPool(pool,[1,0],8,100)).map(r => r.id),[4]);
  } finally { await pool.close(); }
  await assert.rejects(searchInPool(pool,[1,0],8,100), /closed/);
});

test("worker rejects overload and settles outstanding requests on shutdown", async () => {
  const { RetrievalPool } = await import("../lib/retrievalPool");
  const pool = new RetrievalPool(db.name, root, 1, 1);
  const first = assert.rejects(pool.rank([1,0],8,100), /closed/);
  await assert.rejects(pool.rank([1,0],8,100), /busy/);
  await pool.close();
  await first;
});
