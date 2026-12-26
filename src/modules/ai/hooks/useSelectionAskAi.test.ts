import { afterEach, beforeEach, expect, it, vi } from "vitest";

const setPopup = vi.hoisted(() => vi.fn());
vi.mock("react", () => ({
  useState: (initial: unknown) => [initial, setPopup],
  useEffect: (effect: () => void) => effect(),
  useCallback: (fn: unknown) => fn,
}));
vi.mock("@/modules/terminal/lib/terminalSurfaceTarget", () => ({
  isTerminalSurfaceTarget: () => true,
}));

import { useSelectionAskAi } from "./useSelectionAskAi";

const addEventListener = vi.fn();
const capture = vi.fn(() => "selected");

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.stubGlobal("document", { addEventListener });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const mount = (enabled: boolean) =>
  useSelectionAskAi({
    enabled,
    captureActiveSelection: capture,
    askFromSelection: vi.fn(),
  });

it("neither listens nor keeps a popup while AI is not set up", () => {
  mount(false);
  expect(addEventListener).not.toHaveBeenCalled();
  expect(setPopup).toHaveBeenCalledWith(null);
});

it("offers Ask AI at the pointer once AI is set up", () => {
  mount(true);
  const onUp = addEventListener.mock.calls.find(([t]) => t === "mouseup")?.[1];
  onUp({ target: null, clientX: 4, clientY: 8 });
  vi.runAllTimers();
  expect(capture).toHaveBeenCalledOnce();
  expect(setPopup).toHaveBeenCalledWith({ x: 4, y: 8 });
});
