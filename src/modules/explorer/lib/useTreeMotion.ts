import { type RefObject, useLayoutEffect, useRef } from "react";
import { fadeIn, fadeOut, treeChange } from "./treeMotion";

const OPEN_MS = 220;
const CLOSE_MS = 180;
/** Cubic ease-out, which `treeMotion` times the fades by. */
const EASE = "cubic-bezier(0.215, 0.61, 0.355, 1)";

type Pose = { y: number; opacity: number };
type Mounted = { element: HTMLElement; index: number };

type Motion = {
  readonly startedAt: number;
  readonly duration: number;
  readonly at: number;
  readonly added: number;
  /** How far rows below the change travel, in pixels; negative when closing. */
  readonly travel: number;
  /** What the browser scrolled by because the list became shorter. */
  readonly scrolled: number;
  /** Where rows were when this interrupted another motion. */
  readonly from: ReadonlyMap<string, Pose>;
};

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

function poseOf(element: HTMLElement): Pose {
  const style = getComputedStyle(element);
  return {
    y: new DOMMatrixReadOnly(style.transform).m42,
    opacity: Number(style.opacity),
  };
}

/**
 * Moves the rows of the virtual list when a folder opens or closes: its files
 * fade in as the rows below make room, and out as those come back. Rows the
 * list no longer renders finish their way as copies in `ghostsRef`. Only
 * transforms and opacity run, and nothing remains once they end.
 */
export function useTreeMotion({
  listRef,
  ghostsRef,
  scrollRef,
  keys,
  rowHeight,
  scope,
  scrollOffset,
}: {
  /** Holds the rows, each marked with `data-row-key`. */
  listRef: RefObject<HTMLElement | null>;
  ghostsRef: RefObject<HTMLElement | null>;
  scrollRef: RefObject<HTMLElement | null>;
  keys: readonly string[];
  rowHeight: number;
  /** Changes with the shown folder. */
  scope: string | null;
  /** The scroll position last reported, before the browser reacts to a new height. */
  scrollOffset: () => number;
}): void {
  const last = useRef({
    keys,
    rowHeight,
    scope,
    mounted: new Map<string, Mounted>(),
  });
  const motion = useRef<Motion | null>(null);
  const running = useRef(new Map<HTMLElement, Animation>());
  const ghosts = useRef(new Map<string, HTMLElement>());

  // After every render: scrolling mounts rows while a motion is still running.
  useLayoutEffect(() => {
    const list = listRef.current;
    const scroller = scrollRef.current;
    const layer = ghostsRef.current;
    const before = last.current;
    const mounted = new Map<string, Mounted>();
    for (const element of list?.children ?? []) {
      if (!(element instanceof HTMLElement)) continue;
      const { rowKey, virtualRowIndex } = element.dataset;
      if (rowKey !== undefined)
        mounted.set(rowKey, { element, index: Number(virtualRowIndex) });
    }
    last.current = { keys, rowHeight, scope, mounted };

    const stop = () => {
      for (const animation of running.current.values()) animation.cancel();
      running.current.clear();
      layer?.replaceChildren();
      ghosts.current.clear();
      motion.current = null;
    };
    const now = performance.now();
    const play = (
      element: HTMLElement,
      frames: Keyframe[],
      current: Motion,
    ) => {
      const animation = element.animate(frames, {
        duration: current.duration,
        fill: "backwards",
      });
      animation.currentTime = now - current.startedAt;
      running.current.set(element, animation);
      animation.onfinish = () => running.current.delete(element);
      return animation;
    };

    const same =
      before.scope === scope &&
      before.rowHeight === rowHeight &&
      before.keys.length === keys.length &&
      before.keys.every((key, index) => key === keys[index]);
    if (!same) {
      const scrolled = (scroller?.scrollTop ?? 0) - scrollOffset();
      const change =
        list &&
        layer &&
        scroller &&
        scroller.clientHeight > 0 &&
        before.mounted.size > 0 &&
        before.scope === scope &&
        before.rowHeight === rowHeight &&
        !reducedMotion.matches &&
        document.documentElement.dataset.launch === undefined
          ? treeChange(before.keys, keys)
          : null;
      const from = new Map<string, Pose>();
      if (change) {
        const known = new Map(before.mounted);
        for (const [key, element] of ghosts.current)
          known.set(key, { element, index: -1 });
        const interrupted = motion.current;
        const shown = interrupted
          ? Math.min(1, (now - interrupted.startedAt) / interrupted.duration)
          : 1;
        for (const [key, { element, index }] of known) {
          if (!running.current.has(element)) continue;
          // A row React has already removed has no computed style any more.
          const { y, opacity } = element.isConnected
            ? poseOf(element)
            : { y: index * rowHeight, opacity: shown };
          from.set(key, { y: y + scrolled, opacity });
        }
      }
      stop();
      if (!change || !scroller || !layer) return;

      const { at, added, removed } = change;
      const rows = added - removed;
      const room = Math.ceil(scroller.clientHeight / rowHeight) + 1;
      const travel = Math.sign(rows) * Math.min(Math.abs(rows), room);
      const current: Motion = {
        startedAt: now,
        duration: rows > 0 ? OPEN_MS : CLOSE_MS,
        at,
        added,
        travel: travel * rowHeight,
        scrolled,
        from,
      };
      motion.current = current;

      for (const [key, { element, index }] of before.mounted) {
        if (mounted.has(key)) continue;
        const leaving = index >= at && index < at + removed;
        const below = index >= at + removed;
        if (!leaving && !below) continue;
        // The placeholder of a folder that has just been read.
        if (leaving && added > 0) continue;
        const ghost = element.cloneNode(true) as HTMLElement;
        ghost.classList.remove("terax-launch-item");
        const y = index * rowHeight;
        const start = from.get(key) ?? {
          y: y + current.scrolled,
          opacity: 1,
        };
        const end = below ? y + current.travel : start.y;
        const [out, gone] = below
          ? [1, 1]
          : fadeOut(index - at, Math.min(removed, room));
        layer.append(ghost);
        ghosts.current.set(key, ghost);
        play(
          ghost,
          [
            { transform: `translateY(${start.y}px)`, easing: EASE },
            { transform: `translateY(${end}px)` },
          ],
          current,
        ).onfinish = () => {
          running.current.delete(ghost);
          if (ghosts.current.get(key) === ghost) ghosts.current.delete(key);
          ghost.remove();
        };
        if (!below)
          ghost.animate(
            [
              { opacity: start.opacity },
              { opacity: start.opacity, offset: out },
              { opacity: 0, offset: gone },
              { opacity: 0 },
            ],
            { duration: current.duration, fill: "both" },
          );
      }
    }

    const current = motion.current;
    if (!current) return;
    if (now - current.startedAt >= current.duration) {
      motion.current = null;
      return;
    }
    const room = Math.ceil((scroller?.clientHeight ?? 0) / rowHeight) + 1;
    for (const [key, { element, index }] of mounted) {
      if (running.current.has(element)) continue;
      const y = index * rowHeight;
      const entering =
        index >= current.at && index < current.at + current.added;
      const below = index >= current.at + current.added;
      const start = current.from.get(key) ?? {
        y: y + current.scrolled - (below ? current.travel : 0),
        opacity: entering ? 0 : 1,
      };
      if (start.y !== y)
        play(
          element,
          [
            { transform: `translateY(${start.y}px)`, easing: EASE },
            { transform: `translateY(${y}px)` },
          ],
          current,
        );
      if (start.opacity >= 1) continue;
      const [appear, shown] = fadeIn(
        Math.min(index - current.at, room - 1),
        Math.max(1, Math.min(current.added, room)),
      );
      const fade = element.animate(
        [
          { opacity: start.opacity },
          { opacity: start.opacity, offset: appear },
          { opacity: 1, offset: shown },
          { opacity: 1 },
        ],
        { duration: current.duration, fill: "backwards" },
      );
      fade.currentTime = now - current.startedAt;
      if (!running.current.has(element)) {
        running.current.set(element, fade);
        fade.onfinish = () => running.current.delete(element);
      }
    }
  });
}
