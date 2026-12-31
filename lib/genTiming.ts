/**
 * Timing for a provider (model) stream, measured from the moment the provider
 * call starts — independent of routing and retrieval done before it. This is
 * what separates "the model was slow" from "our local work was slow": compare
 * providerFirstTokenMs (TTFT, provider-only) against firstTextMs (from turn
 * start) and the gap is local cost.
 */
export interface StreamTiming {
  /** ms from provider-call start to the first non-empty chunk (null if none). */
  firstTokenMs: number | null;
  /** ms the provider stream took end to end. */
  totalMs: number;
  /** total characters streamed. */
  chars: number;
}

/**
 * Consume a provider stream, forwarding every chunk to `onChunk` (so the caller
 * keeps its own accumulation/flush behaviour) while measuring provider-only
 * latency. The first non-empty chunk sets TTFT; leading empty keep-alives do
 * not.
 */
export async function streamWithTiming(
  chunks: AsyncIterable<string>,
  onChunk: (chunk: string) => void
): Promise<StreamTiming> {
  const start = performance.now();
  let firstTokenMs: number | null = null;
  let chars = 0;
  for await (const chunk of chunks) {
    if (chunk) {
      firstTokenMs ??= performance.now() - start;
      chars += chunk.length;
    }
    await onChunk(chunk);
  }
  return {
    firstTokenMs: firstTokenMs == null ? null : Math.round(firstTokenMs),
    totalMs: Math.round(performance.now() - start),
    chars,
  };
}
