import type { ReviewRecord } from "./sourceReviewAcknowledgments";

/** Prefer the record named in the link. Older bookmarks can still use a fragment. */
export function reviewTargetId(search: string, hash: string, record: ReviewRecord): string | null {
  const requested = new URLSearchParams(search).get(record);
  const legacy = hash.startsWith(`#${record}-`) ? hash.slice(record.length + 2) : "";
  const value = requested ?? legacy;
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) return null;
  return `${record}-${value}`;
}
