import {cosineSimilarity,decodeEmbedding} from "./vectorMath.mjs";

export const vectorSql = `SELECT id, embedding FROM documents
 WHERE project_id = ? AND embedding IS NOT NULL AND quarantined_at IS NULL
 AND superseded_at IS NULL AND source_deleted_at IS NULL ORDER BY id`;

/** @param {Iterable<{id:number,embedding:unknown}>} rows
 * @param {number[]} vector
 * @param {number} limit */
export function rankVectors(rows,vector,limit) {
  if (!Number.isSafeInteger(limit) || limit<=0) return [];
  const scores=[];
  for (const {id,embedding} of rows) {
    const value=decodeEmbedding(embedding);
    if(!value || value.length!==vector.length) continue;
    const score=cosineSimilarity(vector,value);
    if(Number.isFinite(score)) scores.push({id,score});
  }
  scores.sort((a,b)=>b.score-a.score || a.id-b.id);
  return scores.slice(0,limit);
}
