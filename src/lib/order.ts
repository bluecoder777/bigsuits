/**
 * Moves the chosen items, in their current order, to the gap at `gap`
 * (0 = before the first item, `items.length` = after the last).
 */
export function moveTo<T extends { id: string }>(items: T[], ids: ReadonlySet<string>, gap: number): T[] {
  const moving = items.filter((p) => ids.has(p.id));
  const before = items.slice(0, gap).filter((p) => !ids.has(p.id));
  const after = items.slice(gap).filter((p) => !ids.has(p.id));
  return [...before, ...moving, ...after];
}

/** Moves the chosen items one place earlier (-1) or later (1), as one block. */
export function nudge<T extends { id: string }>(items: T[], ids: ReadonlySet<string>, by: -1 | 1): T[] {
  const at = items.flatMap((p, i) => (ids.has(p.id) ? [i] : []));
  if (at.length === 0) return items;
  const gap = by < 0 ? Math.max(0, at[0] - 1) : Math.min(items.length, at[at.length - 1] + 2);
  return moveTo(items, ids, gap);
}

export function sameOrder<T>(a: T[], b: T[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}
