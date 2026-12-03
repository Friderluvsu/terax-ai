import { describe, expect, it } from "vitest";
import {
  isShortcutRecorderTarget,
  SHORTCUT_RECORDER_ATTR,
  shouldDisablePaneSwapShortcut,
} from "@/modules/shortcuts/lib/shortcutScope";

describe("shouldDisablePaneSwapShortcut", () => {
  it.each([
    "pane.swapLeft",
    "pane.swapRight",
    "pane.swapUp",
    "pane.swapDown",
  ] as const)("disables %s outside multi-pane terminals", (id) => {
    expect(shouldDisablePaneSwapShortcut(id, null)).toBe(true);
    expect(shouldDisablePaneSwapShortcut(id, 1)).toBe(true);
    expect(shouldDisablePaneSwapShortcut(id, 2)).toBe(false);
  });

  it("rejects unrelated shortcuts", () => {
    expect(shouldDisablePaneSwapShortcut("pane.focusNext", null)).toBe(false);
    expect(shouldDisablePaneSwapShortcut("editor.undo", 1)).toBe(false);
  });
});

describe("isShortcutRecorderTarget", () => {
  it("matches an element inside a recording shortcut button", () => {
    const target = {
      closest: (selector: string) =>
        selector === `[${SHORTCUT_RECORDER_ATTR}]` ? {} : null,
    };
    expect(isShortcutRecorderTarget(target as unknown as EventTarget)).toBe(
      true,
    );
  });

  it("ignores other targets", () => {
    const target = { closest: () => null };
    expect(isShortcutRecorderTarget(target as unknown as EventTarget)).toBe(
      false,
    );
    expect(isShortcutRecorderTarget(null)).toBe(false);
    expect(isShortcutRecorderTarget({} as EventTarget)).toBe(false);
  });
});
