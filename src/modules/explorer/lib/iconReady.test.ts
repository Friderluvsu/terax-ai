import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const images: { src: string; onload?: () => void; onerror?: () => void }[] = [];

describe("iconReady", () => {
  beforeEach(() => {
    vi.resetModules();
    images.length = 0;
    vi.stubGlobal(
      "Image",
      class {
        src = "";
        constructor() {
          images.push(this);
        }
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("is ready only once the image has loaded, and loads it once", async () => {
    const { iconReady, warmIcon } = await import("./iconReady");
    expect(iconReady("data:a")).toBe(false);
    const first = warmIcon("data:a");
    expect(warmIcon("data:a")).toBe(first);
    expect(images).toHaveLength(1);
    expect(iconReady("data:a")).toBe(false);
    images[0].onload?.();
    await first;
    expect(iconReady("data:a")).toBe(true);
    await warmIcon("data:a");
    expect(images).toHaveLength(1);
  });

  it("does not wait forever for a broken icon", async () => {
    const { iconReady, warmIcon } = await import("./iconReady");
    const load = warmIcon("data:broken");
    images[0].onerror?.();
    await load;
    expect(iconReady("data:broken")).toBe(true);
  });
});
