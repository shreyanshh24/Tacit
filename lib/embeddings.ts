// Local embeddings via @xenova/transformers. Model runs in-process in Node,
// no API key required. Xenova/all-MiniLM-L6-v2 => 384-dim vectors.

import path from "node:path";
import { hosted } from "./hosted";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let extractorPromise: Promise<any> | null = null;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function getExtractor(): Promise<any> {
  if (!extractorPromise) {
    extractorPromise = (async () => {
      const { pipeline, env } = await import("@xenova/transformers");
      // Allow remote model download on first run; cache locally afterward.
      env.allowLocalModels = true;
      if (hosted()) {
        // The build already contains the model, and a hosted disk is read-only.
        env.localModelPath = path.join(process.cwd(), "models") + "/";
        env.allowRemoteModels = false;
        env.useFSCache = false;
      }
      return pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2");
    })();
  }
  return extractorPromise;
}

/**
 * Embed a single string into a 384-dim, L2-normalized vector.
 * Because vectors are normalized, cosine similarity == dot product.
 */
export async function embed(text: string): Promise<number[]> {
  const extractor = await getExtractor();
  const output = await extractor(text, { pooling: "mean", normalize: true });
  return Array.from(output.data as Float32Array).map(Number);
}

/** Warm the model (used by setup script so the demo starts fast). */
export async function warmEmbeddings(): Promise<void> {
  await embed("warmup");
}

/**
 * Embeddings are stored as a packed Float32 BLOB rather than a JSON string:
 * decoding a BLOB is a single typed-array view, which removes the per-row
 * JSON.parse that dominated the vector scan. decodeEmbedding still accepts the
 * legacy JSON-text form, so old rows keep working until they are rewritten.
 */
export function encodeEmbedding(vec: number[]): Buffer {
  const f = Float32Array.from(vec);
  return Buffer.from(f.buffer, f.byteOffset, f.byteLength);
}

export { decodeEmbedding } from "./vectorMath.mjs";
