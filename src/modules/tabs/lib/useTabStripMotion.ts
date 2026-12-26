import { type RefObject, useLayoutEffect, useRef } from "react";

const TIMING = { duration: 200, easing: "cubic-bezier(0.16, 1, 0.3, 1)" };

type Placed = { element: HTMLElement; left: number };

/** Closed tabs fade out where they were, and the rest slide to their places. */
export function useTabStripMotion(
  listRef: RefObject<HTMLElement | null>,
  order: string,
): void {
  const placed = useRef(new Map<string, Placed>());

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per change of the strip
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const before = placed.current;
    const now = new Map<string, Placed>();
    for (const element of list.querySelectorAll<HTMLElement>("[data-tab-id]"))
      now.set(element.dataset.tabId ?? "", {
        element,
        left: element.offsetLeft,
      });
    placed.current = now;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const [id, { element, left }] of now) {
      const old = before.get(id);
      if (old && old.left !== left)
        element.animate(
          [
            { transform: `translateX(${old.left - left}px)` },
            { transform: "none" },
          ],
          TIMING,
        );
    }
    // Another space brings another set of tabs: nothing was closed there.
    if (![...before.keys()].some((id) => now.has(id))) return;
    for (const [id, { element, left }] of before) {
      if (now.has(id)) continue;
      const ghost = element.cloneNode(true) as HTMLElement;
      ghost.removeAttribute("data-tab-id");
      ghost.setAttribute("aria-hidden", "true");
      ghost.inert = true;
      ghost.style.cssText = `position:absolute;top:0;left:${left}px;pointer-events:none`;
      list.append(ghost);
      const animation = ghost.animate(
        [
          { opacity: 1, transform: "none" },
          { opacity: 0, transform: "scale(0.9)" },
        ],
        { duration: 140, easing: "ease-out", fill: "forwards" },
      );
      animation.onfinish = () => ghost.remove();
      animation.oncancel = () => ghost.remove();
    }
  }, [order]);
}
