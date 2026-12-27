import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", (run: () => void) =>
    setTimeout(run, 16),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function gate() {
  const module = await import("./startupGate");
  let open = false;
  const watch = () => {
    void module.afterFirstTerminal().then(() => {
      open = true;
    });
  };
  return { ...module, watch, isOpen: () => open };
}

describe("startupGate", () => {
  it("holds nothing outside a launch", async () => {
    const g = await gate();
    g.firstTerminalHasOutput();
    g.watch();
    await vi.advanceTimersByTimeAsync(0);
    expect(g.isOpen()).toBe(true);
  });

  it("opens after the frame that shows the first output", async () => {
    const g = await gate();
    g.holdForFirstTerminal();
    g.watch();
    g.firstTerminalHasOutput();
    await vi.advanceTimersByTimeAsync(10);
    expect(g.isOpen()).toBe(false);
    expect(g.launchHeld()).toBe(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(g.isOpen()).toBe(true);
    expect(g.launchHeld()).toBe(false);
  });

  it("opens by itself when the terminal stays silent", async () => {
    const g = await gate();
    g.holdForFirstTerminal();
    g.watch();
    await vi.advanceTimersByTimeAsync(999);
    expect(g.isOpen()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(g.isOpen()).toBe(true);
  });
});
