import { type RefObject, useLayoutEffect, useRef } from "react";
import { type Box, type OpenEdge, planPaneMotion } from "./lib/paneMotion";
import {
  beginTerminalResizeInteraction,
  endTerminalResizeInteraction,
} from "./lib/terminalResizeInteraction";

/** `--dur-base` and `--ease-soft` in globals.css. */
const TIMING = { duration: 240, easing: "cubic-bezier(0.4, 0, 0.2, 1)" };
/** Past the last frame, so the grid is fitted to the final size only. */
const HOLD_MS = 280;

/** The cover of an opening pane shrinks away from the edge it opens from. */
const COVER_END: Record<OpenEdge, string> = {
  right: "0 100% 0 0",
  left: "0 0 0 100%",
  bottom: "0 0 100% 0",
  top: "100% 0 0 0",
};

type Cells = Map<string, { cell: HTMLElement; box: Box }>;

function readCells(stack: HTMLElement | null, tabId: number): Cells {
  const cells: Cells = new Map();
  const cards = stack?.querySelectorAll<HTMLElement>(
    `[data-pane-tab="${tabId}"][data-pane-card]`,
  );
  for (const card of cards ?? []) {
    const cell = card.parentElement;
    const leaf = card.dataset.paneCard;
    // Panes hidden behind a zoomed one keep their place but are not on screen.
    if (!cell || !leaf || getComputedStyle(cell).visibility === "hidden")
      continue;
    cells.set(leaf, { cell, box: cell.getBoundingClientRect() });
  }
  return cells;
}

function boxes(cells: Cells): Map<string, Box> {
  return new Map([...cells].map(([leaf, { box }]) => [leaf, box]));
}

/** An empty card that draws back from the zoomed pane's place to its own. */
function shrinkCover(stack: HTMLElement | null, from: Box, to: Box): void {
  if (!stack) return;
  const area = stack.getBoundingClientRect();
  const inset = (box: Box) => ({
    left: `${((box.x - area.x) / area.width) * 100}%`,
    top: `${((box.y - area.y) / area.height) * 100}%`,
    width: `${(box.width / area.width) * 100}%`,
    height: `${(box.height / area.height) * 100}%`,
  });
  const cover = document.createElement("div");
  cover.setAttribute("aria-hidden", "true");
  cover.className =
    "pointer-events-none absolute z-40 rounded-[11px] border border-[var(--pane-focus)] bg-[var(--terminal-background,var(--background))]";
  stack.append(cover);
  const animation = cover.animate(
    [
      { ...inset(from), opacity: 1 },
      { ...inset(to), opacity: 1, offset: 0.8 },
      { ...inset(to), opacity: 0 },
    ],
    { ...TIMING, duration: 300, fill: "both" },
  );
  animation.onfinish = () => cover.remove();
  animation.oncancel = () => cover.remove();
}

/**
 * Animates the active tab's framed panes when one is split, closed or zoomed.
 * Terminals keep their grid meanwhile, as during a divider drag, so programs
 * see one resize. `layout` names the panes in order and the zoomed one.
 */
export function usePaneMotion(
  stackRef: RefObject<HTMLElement | null>,
  tabId: number,
  layout: string,
  zoomed: boolean,
): void {
  const last = useRef({ tabId, layout, zoomed });
  const unzoomed = useRef(false);
  const before = useRef<Map<string, Box> | null>(null);
  const hold = useRef<{ timer: ReturnType<typeof setTimeout> } | null>(null);

  // The old layout is still in the DOM while its successor renders. Reading it
  // here costs one layout per change; keeping it current would cost an observer.
  if (last.current.layout !== layout || last.current.tabId !== tabId) {
    before.current =
      last.current.tabId === tabId
        ? boxes(readCells(stackRef.current, tabId))
        : null;
    unzoomed.current = last.current.zoomed && !zoomed;
    last.current = { tabId, layout, zoomed };
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per layout change
  useLayoutEffect(() => {
    const old = before.current;
    before.current = null;
    if (!old || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const cells = readCells(stackRef.current, tabId);
    const plan = planPaneMotion(old, boxes(cells), unzoomed.current);
    for (const motion of plan) {
      const target = cells.get(motion.leaf);
      if (!target) continue;
      const { cell, box } = target;
      if (motion.kind === "shrink") {
        shrinkCover(stackRef.current, motion.from, box);
        continue;
      }
      if (motion.kind === "open") {
        cell.animate(
          [
            { opacity: 1, inset: "0" },
            { opacity: 1, inset: COVER_END[motion.edge] },
          ],
          { ...TIMING, pseudoElement: "::after" },
        );
        continue;
      }
      // Percentages of the slot, so the app zoom does not matter.
      const { from } = motion;
      cell.animate(
        [
          {
            left: `${((from.x - box.x) / box.width) * 100}%`,
            top: `${((from.y - box.y) / box.height) * 100}%`,
            width: `${(from.width / box.width) * 100}%`,
            height: `${(from.height / box.height) * 100}%`,
          },
          { left: "0%", top: "0%", width: "100%", height: "100%" },
        ],
        TIMING,
      );
      // The pane was on screen already: nothing to unveil.
      cell.animate([{ opacity: 0 }, { opacity: 0 }], {
        ...TIMING,
        pseudoElement: "::after",
      });
    }
    if (!plan.some((motion) => motion.kind === "grow")) return;
    if (hold.current) clearTimeout(hold.current.timer);
    beginTerminalResizeInteraction(hold);
    hold.current = {
      timer: setTimeout(() => {
        hold.current = null;
        endTerminalResizeInteraction(hold);
      }, HOLD_MS),
    };
  }, [tabId, layout]);
}
