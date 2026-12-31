/** Stored times are UTC without a zone. A date with no time stays on its own day. */
export function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const day = value.match(/^(\d{4})-(\d\d)-(\d\d)$/);
  const at = day ? new Date(+day[1], +day[2] - 1, +day[3])
    : new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : value.replace(" ", "T") + "Z");
  return Number.isFinite(at.getTime()) ? at : null;
}

export function ago(value: string | null | undefined, now = Date.now()): string {
  const at = parseDate(value);
  if (!at) return "";
  const minutes = Math.max(0, Math.round((now - at.getTime()) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return minutes + " min ago";
  if (minutes < 60 * 24) { const h = Math.round(minutes / 60); return h + (h === 1 ? " hour ago" : " hours ago"); }
  return at.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** "Today", "Yesterday" or "31 Dec 2026". */
export function dayName(value: string | null | undefined, now = new Date()): string {
  const at = parseDate(value);
  if (!at) return "No date";
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(now) - start(at)) / 86400000);
  return days === 0 ? "Today" : days === 1 ? "Yesterday" : shortDate(value);
}

export const shortDate = (value: string | null | undefined) =>
  parseDate(value)?.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) ?? "No date";
