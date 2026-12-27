import type { CSSProperties } from "react";

/** Rows past this one enter together, so a tall window does not keep anyone waiting. */
const LAST_STEP = 48;

/** Place of a `.terax-launch-item` in the top-to-bottom entrance of the window. */
export function launchOrder(index: number): CSSProperties {
  return { "--launch-i": Math.min(index, LAST_STEP) } as CSSProperties;
}

export const LAUNCH_ORDER_LAST = launchOrder(LAST_STEP);
