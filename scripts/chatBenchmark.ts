import assert from "node:assert/strict";
import type {Database} from "better-sqlite3";
import type {RetrievedDoc} from "../lib/retrieval";
import {encodeEmbedding} from "../lib/embeddings";

export function seedChat(db:Database, count:number, records:{text:string;vector:number[]}[]) {
  assert.ok(count >= 8 && records.length >= 3);
  const rows = records.map(r=>[r.text,encodeEmbedding(r.vector)] as const);
  const insert = db.prepare("INSERT INTO documents(project_id,source,source_id,content,embedding,quarantined_at,superseded_at) VALUES(?,'upload',?,?,?,?,?)");
  db.transaction(()=>{
    db.exec("INSERT OR IGNORE INTO projects(id,team_id,name) VALUES(1,1,'Synthetic'),(2,1,'Other')");
    const existing = Number(db.prepare("SELECT count(*) FROM documents").pluck().get());
    if (!existing) {
      insert.run(2,"FOREIGN",...rows[0],null,null);
      insert.run(1,"UNVERIFIED",...rows[0],"2026-01-01",null);
      insert.run(1,"RETIRED",...rows[0],null,"2026-01-01");
    }
    for(let i=existing ? existing-3 : 0;i<count;i++){
      const index = i<2 ? i : 2+(i-2)%(rows.length-2);
      insert.run(1,"DOC-"+(i+1),...rows[index],null,null);
    }
  })();
}

export function verifyHits(hits:RetrievedDoc[]) {
  const ids = hits.map(h=>h.source_id);
  assert.equal(new Set(ids).size,8);
  assert.ok(ids.includes("DOC-1") && ids.includes("DOC-2"),"Expected both migration records");
  assert.ok(ids.every(id=>id && /^DOC-\d+$/.test(id)), "Unexpected cross-project or inactive result");
}
