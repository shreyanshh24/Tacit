import {id,type PgExecutor} from "../lib/database";
import {requireProjectId,type ProjectId} from "../lib/projectScope";
import {usableVector} from "../lib/memoryStore";
import {decodeEmbedding} from "../lib/vectorMath.mjs";

// Explicit pilot backfill. Lock and recheck the source in the insert statement
// so an edit racing the conversion cannot republish an obsolete vector.
export async function refreshVectors(db:PgExecutor,project:ProjectId){
  requireProjectId(project);
  let cursor=0,inserted=0,skipped=0;
  for(;;){
    const {rows}=await db.query(`SELECT id,embedding_blob,embedding_text FROM tacit_full.documents d
      WHERE project_id=$1 AND id>$2 AND (embedding_blob IS NOT NULL OR embedding_text IS NOT NULL)
      AND quarantined_at IS NULL AND superseded_at IS NULL AND source_deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM tacit_full.document_vectors v WHERE v.document_id=d.id)
      ORDER BY id LIMIT 128`,[project,cursor]);
    if(!rows.length) return {inserted,skipped};
    for(const row of rows){
      cursor=id(row.id);
      const vector=decodeEmbedding(row.embedding_blob??row.embedding_text);
      if(!vector || !usableVector(vector)){skipped++;continue;}
      const result=await db.query(`INSERT INTO tacit_full.document_vectors(project_id,document_id,embedding)
        SELECT project_id,id,$3::vector FROM tacit_full.documents WHERE project_id=$1 AND id=$2
          AND quarantined_at IS NULL AND superseded_at IS NULL AND source_deleted_at IS NULL
          AND embedding_blob IS NOT DISTINCT FROM $4::bytea AND embedding_text IS NOT DISTINCT FROM $5::text
        FOR UPDATE ON CONFLICT DO NOTHING RETURNING document_id`,
        [project,cursor,JSON.stringify(vector),row.embedding_blob,row.embedding_text]);
      if(result.rows.length) inserted++; else skipped++;
    }
  }
}
