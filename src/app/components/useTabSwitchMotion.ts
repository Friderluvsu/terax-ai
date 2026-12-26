import type { Tab } from "@/modules/tabs";
import { type RefObject, useLayoutEffect, useRef } from "react";

const TIMING = { duration: 240, easing: "cubic-bezier(0.4, 0, 0.2, 1)" };
const TRAVEL_PX = 24;

/**
 * Brings a tab in from the side it sits on in the strip. Views slide and fade.
 * A terminal is drawn on a canvas under the DOM, so its cover (`terax-unveil`)
 * slides off it instead.
 */
export function useTabSwitchMotion(
  surfaceRef: RefObject<HTMLElement | null>,
  tabs: readonly Tab[],
  activeId: number,
): void {
  const index = tabs.findIndex((tab) => tab.id === activeId);
  const last = useRef({ activeId, index });

  // biome-ignore lint/correctness/useExhaustiveDependencies: reordering tabs is not a switch
  useLayoutEffect(() => {
    const from = last.current;
    last.current = { activeId, index };
    const surface = surfaceRef.current;
    if (!surface || from.activeId === activeId) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const side = index >= from.index ? 1 : -1;
    const terminal = surface.querySelector<HTMLElement>(
      `[data-terminal-tab="${activeId}"]`,
    );
    if (terminal) {
      terminal.animate(
        [
          { opacity: 1, transform: "none" },
          { opacity: 1, transform: `translateX(${-side * 100}%)` },
        ],
        { ...TIMING, pseudoElement: "::after" },
      );
      return;
    }
    surface.querySelector(':scope > :not([aria-hidden="true"])')?.animate(
      [
        { opacity: 0, transform: `translateX(${side * TRAVEL_PX}px)` },
        { opacity: 1, transform: "none" },
      ],
      TIMING,
    );
  }, [activeId]);

  useLayoutEffect(() => {
    last.current.index = index;
  }, [index]);
}
