import { useLayoutEffect, useRef, useState } from "react";
import { afterFirstTerminal, launchHeld } from "@/lib/startupGate";

/** Covers the last staggered row; see `.terax-launch-item` in globals.css. */
export const REVEAL_MS = 1600;

/**
 * False while a launch brings up its first terminal: the window shows only that. Then
 * `prepare` runs, and what mounts next enters row by row (`html[data-launch]`).
 */
export function useLaunchReveal(prepare: () => Promise<void>): boolean {
  const [ready, setReady] = useState(() => !launchHeld());
  const prepareRef = useRef(prepare);

  useLayoutEffect(() => {
    const root = document.documentElement;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    const reveal = () => {
      if (!live) return;
      root.dataset.launch = "";
      timer = setTimeout(() => delete root.dataset.launch, REVEAL_MS);
      setReady(true);
    };
    if (launchHeld()) {
      void afterFirstTerminal().then(prepareRef.current).then(reveal, reveal);
    } else reveal();
    return () => {
      live = false;
      clearTimeout(timer);
      delete root.dataset.launch;
    };
  }, []);

  return ready;
}
