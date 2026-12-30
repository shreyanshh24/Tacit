import type { Database } from "better-sqlite3";
import { embed, encodeEmbedding } from "../lib/embeddings";
import { distractors, evaluationDocs } from "./evalCorpus";

/** Both runners create a disposable DB before calling this. Never clear existing data here. */
export async function seedEvaluation(db: Database) {
  const evidence = evaluationDocs();
  const noise = distractors(32);
  const docs = [...evidence, ...noise];
  const vectors: Buffer[] = [];
  for (const doc of docs) vectors.push(encodeEmbedding(await embed(doc.content)));
  const insert = db.prepare(`INSERT INTO documents
    (id,project_id,source,source_id,content,embedding,quarantined_at,superseded_at)
    VALUES(?,?,'upload',?,?,?,?,?)`);
  const docId = (key:string) => {
    const index = evidence.findIndex(d=>!d.excluded && d.sourceId===key);
    if (index < 0) throw Error("Missing seed "+key);
    return index+1;
  };
  db.transaction(() => {
    const rows = 10000 + evidence.filter(d=>d.excluded).length;
    for (let i=0; i<rows; i++) {
      const j = i<evidence.length ? i : evidence.length+(i-evidence.length)%noise.length;
      const doc = docs[j];
      insert.run(i+1,doc.excluded==="foreign"?2:1,i<evidence.length?doc.sourceId:"DISTRACTOR_"+i,
        doc.content,vectors[j],doc.excluded==="quarantine"?"2026-01-01":null,
        doc.excluded==="superseded"?"2026-01-01":null);
    }
    const decision = db.prepare(`INSERT INTO decisions(id,project_id,title,decision,source_document_id,source_ids)
      VALUES(?,1,'Migration',?,?,'[]')`);
    decision.run(1,"Wait for multiple organizations in production",docId("UPLOAD-ORIG"));
    decision.run(2,"Move to PostgreSQL with pgvector before private beta for concurrent writes",docId("UPLOAD-REV"));
    db.exec("INSERT INTO decision_versions(project_id,previous_id,decision_id,version,changed_by,reason) VALUES (1,1,2,2,1,'Concurrent writes')");
  })();
}
