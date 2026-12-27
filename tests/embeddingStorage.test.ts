import assert from "node:assert/strict";
import { after, test } from "node:test";
import { openSqliteFixture } from "./sqliteFixture";
import { encodeEmbedding, decodeEmbedding } from "../lib/embeddings";

const { db, close } = openSqliteFixture();
after(close);

const near = (a: number[], b: number[], eps = 1e-6) =>
  a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) < eps);

test("encode/decode round-trips a vector through Float32 (within float32 precision)", () => {
  const v = [0.5, -0.25, 0.75, 0.1, -1];
  const back = decodeEmbedding(encodeEmbedding(v));
  assert.ok(back && near(back, v), `round-trip mismatch: ${back}`);
});

test("decodeEmbedding still reads the legacy JSON-text form and rejects junk", () => {
  assert.deepEqual(decodeEmbedding("[1,0,0.5]"), [1, 0, 0.5]);
  assert.equal(decodeEmbedding(null), null);
  assert.equal(decodeEmbedding("not json"), null);
});

test("searchWithVector ranks over BLOB storage and returns full content for winners", async () => {
  const { searchWithVector } = await import("../lib/retrieval");
  db.exec("DELETE FROM documents");
  db.exec("INSERT OR IGNORE INTO projects(id,team_id,name) VALUES(100,1,'P')");
  const ins = db.prepare("INSERT INTO documents(project_id,source,source_id,content,embedding) VALUES(100,'upload',?,?,?)");
  ins.run("A", "aligned doc", encodeEmbedding([1, 0]));
  ins.run("B", "orthogonal doc", encodeEmbedding([0, 1]));

  const hits = searchWithVector([1, 0], 8, 100);
  assert.deepEqual(hits.map((h) => h.source_id), ["A", "B"]);
  assert.ok(Math.abs(hits[0].score - 1) < 1e-6);
  assert.equal(hits[0].content, "aligned doc"); // phase-2 content fetched
});

test("backfill converts legacy text embeddings to BLOBs, preserving the vector", async () => {
  const { backfillEmbeddingBlobs } = await import("../lib/db");
  db.exec("DELETE FROM documents");
  db.exec("INSERT OR IGNORE INTO projects(id,team_id,name) VALUES(100,1,'P')");
  db.prepare("INSERT INTO documents(id,project_id,source,source_id,content,embedding) VALUES(1,100,'upload','T','t',?)")
    .run(JSON.stringify([0.25, 0.75]));
  assert.equal(db.prepare("SELECT typeof(embedding) FROM documents WHERE id=1").pluck().get(), "text");

  backfillEmbeddingBlobs(db);

  assert.equal(db.prepare("SELECT typeof(embedding) FROM documents WHERE id=1").pluck().get(), "blob");
  const back = decodeEmbedding(db.prepare("SELECT embedding FROM documents WHERE id=1").pluck().get());
  assert.ok(back && near(back, [0.25, 0.75]));
});
