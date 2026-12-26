// JSON from older runs and model responses is untrusted at display time.
// Read only known fields, without mutating history or fabricating defaults.
export function displayReader() {
  let incomplete = false;
  function invalid() {
    incomplete = true;
    return undefined;
  }
  function record(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown> : invalid();
  }
  function rows(value: unknown) {
    return Array.isArray(value)
      ? value.map(record).filter(row => row !== undefined)
      : invalid() ?? [];
  }
  function text(value: unknown) {
    if (value == null) return undefined;
    return typeof value === "string" ? value : invalid();
  }
  function count(value: unknown) {
    if (value == null) return undefined;
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : invalid();
  }
  function strings(value: unknown): string[] | undefined {
    if (value == null) return undefined;
    return Array.isArray(value) && value.every(item => typeof item === "string") ? value : invalid();
  }
  return { record, rows, text, count, strings, invalid, get incomplete() { return incomplete; } };
}
