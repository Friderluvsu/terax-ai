import { describe, expect, it, vi } from "vitest";
import type { SerializedTab } from "@/modules/spaces/lib/serialize";

vi.mock("@/modules/terminal/ghostty/preloadTerminal", () => ({
  preloadTerminal: vi.fn(),
}));

import { opensOnTerminal } from "./startup";

const space = (id: string) => ({
  id,
  name: id,
  root: null,
  env: { kind: "local" as const },
  createdAt: 0,
  updatedAt: 0,
});
const editor: SerializedTab = { kind: "editor", path: "/a.ts" };
const terminal: SerializedTab = { kind: "terminal", tree: { kind: "leaf" } };

function loaded(tabs: SerializedTab[], activeTabIndex: number) {
  return {
    spaces: [space("a"), space("b")],
    activeId: "b",
    states: new Map([["b", { tabs, activeTabIndex }]]),
  };
}

describe("opensOnTerminal", () => {
  it("follows the active space's active tab", () => {
    expect(opensOnTerminal(loaded([editor, terminal], 1))).toBe(true);
    expect(opensOnTerminal(loaded([editor, terminal], 0))).toBe(false);
    expect(opensOnTerminal(loaded([editor], 9))).toBe(false);
  });

  it("expects a terminal when nothing is saved", () => {
    expect(opensOnTerminal(loaded([], 0))).toBe(true);
    expect(
      opensOnTerminal({ spaces: [], activeId: null, states: new Map() }),
    ).toBe(true);
  });
});
