/** Cosine similarity. Vectors from embed() are normalized, so this is a dot
 *  product, but we normalize defensively in case a raw vector sneaks in.
 * @param {number[]} a
 * @param {number[]} b
 */
export function cosineSimilarity(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** @param {unknown} value @returns {number[] | null} */
export function decodeEmbedding(value) {
  if (value == null) return null;
  if (typeof value === "string") {
    try {
      const v = JSON.parse(value);
      return Array.isArray(v) ? v : null;
    } catch {
      return null;
    }
  }
  if (value instanceof Uint8Array) {
    if (value.byteLength % 4 !== 0) return null;
    const f = new Float32Array(value.buffer, value.byteOffset, value.byteLength / 4);
    return Array.from(f);
  }
  return null;
}
