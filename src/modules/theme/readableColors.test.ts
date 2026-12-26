import { describe, expect, it } from "vitest";
import { readableColors } from "./readableColors";
import { listBuiltinThemes } from "./themes";

function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("readableColors", () => {
  it("makes text and focus rings readable in every built-in theme", () => {
    for (const theme of listBuiltinThemes()) {
      for (const [mode, variant] of Object.entries(theme.variants)) {
        if (!variant?.colors?.mutedForeground) continue;
        const c = readableColors(variant.colors);
        for (const surface of [c.background, c.card]) {
          if (!surface) continue;
          const at = `${theme.id}/${mode} on ${surface}`;
          expect(
            contrast(c.mutedForeground ?? "", surface),
            at,
          ).toBeGreaterThanOrEqual(4.5);
          expect(
            contrast(c.foreground ?? "", surface),
            at,
          ).toBeGreaterThanOrEqual(4.5);
          if (c.ring)
            expect(contrast(c.ring, surface), at).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });

  it("keeps colors that already pass", () => {
    const colors = {
      background: "#141414",
      foreground: "#f7f7f7",
      card: "#1d1d1d",
      mutedForeground: "#a3a3a3",
      ring: "#8a8a8a",
    };
    expect(readableColors(colors)).toEqual(colors);
  });

  it("leaves values it cannot parse alone", () => {
    const colors = {
      background: "oklch(0.2 0 0)",
      foreground: "#ffffff",
      mutedForeground: "#222222",
    };
    expect(readableColors(colors)).toBe(colors);
  });
});
