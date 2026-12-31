export interface Versioned {
  id: number; title: string | null; decision: string | null; reasoning?: string | null; ts: string | null;
  changedAt?: string | null; changeReason?: string | null; changedByName?: string | null; savedByName?: string | null;
  replaces?: number | null; supersededBy?: number | null; source_ids?: string[];
  people?: { name?: string }[]; alternatives?: { option?: string }[];
}
/** The version in force, with the ones it replaced, newest first. */
export interface DecisionGroup<T> { current: T; earlier: T[] }

export const decidedAt = (d: Versioned) => d.changedAt ?? d.ts ?? "";

/** Who made or saved this. Null when only a document says so. */
export const decidedBy = (d: Versioned) =>
  d.changedByName || d.savedByName || d.people?.map(p => p.name).filter(Boolean).slice(0, 2).join(" and ") || null;

export function groupDecisions<T extends Versioned>(decisions: T[]): DecisionGroup<T>[] {
  const byId = new Map(decisions.map(d => [d.id, d]));
  const groups: DecisionGroup<T>[] = [], seen = new Set<number>();
  const collect = (current: T) => {
    seen.add(current.id);
    const earlier: T[] = [];
    for (let d = current; ;) {
      const previous = d.replaces == null ? undefined : byId.get(d.replaces);
      if (!previous || seen.has(previous.id)) break;
      seen.add(previous.id); earlier.push(previous); d = previous;
    }
    groups.push({ current, earlier });
  };
  decisions.filter(d => d.supersededBy == null || !byId.has(d.supersededBy)).forEach(collect);
  // Anything a broken link left behind still has to be visible.
  decisions.filter(d => !seen.has(d.id)).forEach(d => { if (!seen.has(d.id)) collect(d); });
  return groups.sort((a, b) => decidedAt(b.current).localeCompare(decidedAt(a.current)) || b.current.id - a.current.id);
}

/** Every word has to appear somewhere in the decision or one of its earlier versions. */
export function searchDecisions<T extends Versioned>(groups: DecisionGroup<T>[], query: string): DecisionGroup<T>[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return groups;
  return groups.filter(group => {
    const text = [group.current, ...group.earlier].flatMap(d => ["#" + d.id, d.title, d.decision, d.reasoning, d.changeReason,
      d.changedByName, d.savedByName, ...(d.source_ids ?? []), ...(d.people ?? []).map(p => p.name), ...(d.alternatives ?? []).map(a => a.option)])
      .filter(Boolean).join(" ").toLowerCase();
    return words.every(word => text.includes(word));
  });
}
