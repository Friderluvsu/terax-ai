import type { ShortcutId } from "@/modules/shortcuts/shortcuts";

function isPaneSwapShortcut(id: ShortcutId): boolean {
  return (
    id === "pane.swapLeft" ||
    id === "pane.swapRight" ||
    id === "pane.swapUp" ||
    id === "pane.swapDown"
  );
}

export function shouldDisablePaneSwapShortcut(
  id: ShortcutId,
  terminalPaneCount: number | null,
): boolean {
  return (
    isPaneSwapShortcut(id) &&
    (terminalPaneCount === null || terminalPaneCount < 2)
  );
}

/** Marks the Settings key recorder while it listens, so app shortcuts do not
 *  fire on the combination being recorded (Settings can be a main-window tab). */
export const SHORTCUT_RECORDER_ATTR = "data-shortcut-recording";

export function isShortcutRecorderTarget(target: EventTarget | null): boolean {
  const el = target as { closest?: (selector: string) => unknown } | null;
  return Boolean(el?.closest?.(`[${SHORTCUT_RECORDER_ATTR}]`));
}
