export type TreeChange = {
  /** Index of the first row that came or went. */
  readonly at: number;
  readonly added: number;
  readonly removed: number;
};

/**
 * The one run of rows that appeared or disappeared between two lists, or null
 * when the change is anything else (a refresh, another folder, a rename), which
 * is shown at once. A folder read for the first time shows one placeholder row,
 * and that one may be swapped for its files.
 */
export function treeChange(
  before: readonly string[],
  after: readonly string[],
): TreeChange | null {
  const shorter = Math.min(before.length, after.length);
  let at = 0;
  while (at < shorter && before[at] === after[at]) at++;
  let tail = 0;
  while (
    tail < shorter - at &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail++;
  const removed = before.length - at - tail;
  const added = after.length - at - tail;
  if (at === 0 || removed + added === 0) return null;
  const placeholder = removed === 1 && before[at].startsWith("loading:");
  if (added > 0 && removed > 0 && !placeholder) return null;
  return { at, added, removed };
}

/** When, from 0 to 1, a cubic ease-out has covered `share` of its way. */
function reached(share: number): number {
  return 1 - Math.cbrt(1 - Math.min(1, Math.max(0, share)));
}

/** The part of the motion in which row `index` of `count` opening rows fades in: as the rows below uncover it. */
export function fadeIn(index: number, count: number): [number, number] {
  const start = Math.min(0.6, reached(index / count));
  return [start, Math.min(1, start + 0.4)];
}

/** The same for closing rows: gone before the rows below cover them. */
export function fadeOut(index: number, count: number): [number, number] {
  const end = Math.max(0.08, reached(1 - (index + 1) / count));
  return [Math.max(0, end - 0.4), end];
}
