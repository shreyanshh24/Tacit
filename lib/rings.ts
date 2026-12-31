// Shape of the stone, in units of its own radius. The shader in components/Stone.tsx
// draws the same outline, so pointing and labels line up with what is on screen.
export const MAX_RINGS = 9;
export const MAX_DRIFTS = 3;
const CORE = 0.13;

export interface RingDecision { id: number; title: string | null; decision: string; ts?: string | null; changedAt?: string | null; supersededBy?: number | null }

/** Oldest first. Keep every decision in a conflict, then fill with the newest. */
export function pickRings(decisions: RingDecision[], required: number[], max = MAX_RINGS): RingDecision[] {
  const when = (d: RingDecision) => d.changedAt ?? d.ts ?? "";
  const sorted = decisions.filter(d => d.supersededBy == null || required.includes(d.id))
    .sort((a, b) => when(a) < when(b) ? -1 : when(a) > when(b) ? 1 : a.id - b.id);
  const keep = new Set(sorted.filter(d => required.includes(d.id)).slice(-max).map(d => d.id));
  for (const d of [...sorted].reverse()) { if (keep.size >= max) break; keep.add(d.id); }
  return sorted.filter(d => keep.has(d.id));
}

export const ringRadius = (index: number, count: number) =>
  count < 2 ? 1 : CORE + (index * (1 - CORE)) / (count - 1);

/** The uneven outline, which slowly shifts with time. */
export const wobble = (angle: number, time: number) =>
  1 + 0.034 * Math.sin(2 * angle + 0.6 + time * 0.13) + 0.017 * Math.sin(3 * angle + 1.9 - time * 0.1)
    + 0.007 * Math.sin(7 * angle + time * 0.17);

// Where a conflict leaves its ring: start and end angle in degrees, and how far it drifts.
export const SLOTS = [[284, 208, 0.2], [72, 142, 0.17], [338, 384, 0.15]] as const;

export const driftEnd = (radius: number, slot: number, time: number): [number, number] => {
  const [, to, out] = SLOTS[slot], angle = (to * Math.PI) / 180, length = (radius + out) * wobble(angle, time);
  return [length * Math.cos(angle), length * Math.sin(angle)];
};

/** The ring closest to a point measured from the centre, or -1 outside the stone. */
export function ringAt(x: number, y: number, count: number, time = 0) {
  const r = Math.hypot(x, y) / wobble(Math.atan2(y, x), time);
  if (!count || r > 1.05) return -1;
  if (count < 2) return 0;
  return Math.max(0, Math.min(count - 1, Math.round(((r - CORE) / (1 - CORE)) * (count - 1))));
}
