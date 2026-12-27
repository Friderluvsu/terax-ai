import { useState } from "react";

/** Whether the panes present in both lists stand in the same order. */
export function keepsOrder(
  before: readonly number[],
  after: readonly number[],
): boolean {
  const kept = after.filter((id) => before.includes(id));
  return before
    .filter((id) => after.includes(id))
    .every((id, index) => id === kept[index]);
}

/**
 * A key for a split's panel group. react-resizable-panels sorts panels only as they mount:
 * when a move changes the order of panes that stay, its layout and its constraints disagree
 * and it throws, which takes the whole window down. A new key gives it a fresh group then;
 * splits and closes keep the group, and with it the sizes and the mounted terminals.
 */
export function useSplitGroupKey(slots: readonly number[]): number {
  const [group, setGroup] = useState({ slots, key: 0 });
  if (group.slots.join() === slots.join()) return group.key;
  const key = group.key + (keepsOrder(group.slots, slots) ? 0 : 1);
  setGroup({ slots, key });
  return key;
}
