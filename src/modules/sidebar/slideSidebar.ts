import {
  beginTerminalResizeInteraction,
  endTerminalResizeInteraction,
} from "@/modules/terminal/lib/terminalResizeInteraction";

/** Covers `--dur-base`, which the transition in globals.css runs for. */
const SLIDE_MS = 280;

const token = {};
let slide: {
  collapsed: boolean;
  timer: ReturnType<typeof setTimeout>;
  group: Element | null;
} | null = null;

/** Where a slide still under way is heading; null when the sidebar is at rest
 *  and its measured width can be trusted. */
export function slidingToCollapsed(): boolean | null {
  return slide?.collapsed ?? null;
}

/**
 * Lets the next panel size change slide instead of jump. Terminals keep their
 * grid until it ends, as during a divider drag, so the shell is resized once.
 */
export function slideSidebar(collapsed: boolean): void {
  if (slide) clearTimeout(slide.timer);
  const group = document.getElementById("sidebar")?.parentElement ?? null;
  group?.setAttribute("data-sliding", "");
  beginTerminalResizeInteraction(token);
  const timer = setTimeout(() => {
    group?.removeAttribute("data-sliding");
    slide = null;
    endTerminalResizeInteraction(token);
  }, SLIDE_MS);
  slide = { collapsed, timer, group };
}
