import { describe, expect, it } from "vitest";
import { wholePixelHeight } from "./rowHeight";

describe("wholePixelHeight", () => {
  it("puts every row on a whole screen pixel at any zoom", () => {
    for (const ratio of [1, 1.25, 1.5, 2, 3]) {
      for (let percent = 50; percent <= 200; percent += 5) {
        const scale = (percent / 100) * ratio;
        const height = wholePixelHeight(24, percent / 100, ratio);
        expect(Math.abs(height - 24) * scale).toBeLessThanOrEqual(0.5 + 1e-9);
        for (const index of [1, 7, 500]) {
          const top = index * height * scale;
          expect(top).toBeCloseTo(Math.round(top), 6);
        }
      }
    }
  });

  it("keeps the height where it already fits", () => {
    expect(wholePixelHeight(24, 1, 2)).toBe(24);
    expect(wholePixelHeight(24, 0, 2)).toBe(24);
  });
});
