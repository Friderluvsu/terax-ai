import { terminalResizeInteractionActive } from "@/modules/terminal/lib/terminalResizeInteraction";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { slideSidebar, slidingToCollapsed } from "./slideSidebar";

const attrs = new Set<string>();

describe("slideSidebar", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    attrs.clear();
    const parentElement = {
      style: { setProperty: () => {} },
      setAttribute: (name: string) => attrs.add(name),
      removeAttribute: (name: string) => attrs.delete(name),
    };
    vi.stubGlobal("document", { getElementById: () => ({ parentElement }) });
  });
  afterEach(() => {
    vi.runAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("holds terminal grids only while the sidebar slides", () => {
    slideSidebar(true, 260);
    expect(attrs.has("data-sliding")).toBe(true);
    expect(terminalResizeInteractionActive()).toBe(true);
    vi.runAllTimers();
    expect(attrs.has("data-sliding")).toBe(false);
    expect(terminalResizeInteractionActive()).toBe(false);
    expect(slidingToCollapsed()).toBeNull();
  });

  it("reports the new direction when reversed midway", () => {
    slideSidebar(true, 260);
    vi.advanceTimersByTime(100);
    slideSidebar(false, 260);
    expect(slidingToCollapsed()).toBe(false);
    vi.advanceTimersByTime(200);
    expect(terminalResizeInteractionActive()).toBe(true);
    vi.advanceTimersByTime(100);
    expect(terminalResizeInteractionActive()).toBe(false);
  });
});
