/** A terminal that prints nothing must not hold the rest of the window back. */
const LONGEST_HOLD_MS = 1000;

let held: Promise<void> | null = null;
let release: (() => void) | null = null;
let opened = false;

/** Keeps heavy secondary modules off the main thread until the first terminal has text. */
export function holdForFirstTerminal(): void {
  if (held) return;
  held = new Promise<void>((resolve) => {
    release = resolve;
    setTimeout(resolve, LONGEST_HOLD_MS);
  }).then(() => {
    opened = true;
  });
}

/** The first terminal got output: whatever waits runs once the frame showing it is painted. */
export function firstTerminalHasOutput(): void {
  if (!release) return;
  const open = release;
  release = null;
  requestAnimationFrame(() => setTimeout(open, 0));
}

/** A launch is still bringing its first terminal up. */
export function launchHeld(): boolean {
  return held !== null && !opened;
}

/** Resolves at once unless a launch is still bringing its first terminal up. */
export function afterFirstTerminal(): Promise<void> {
  return held ?? Promise.resolve();
}
