import type { ThemeColors } from "./types";

type Rgb = readonly [number, number, number];

/** WCAG 2.2 AA minimums: 1.4.3 for text, 1.4.11 for focus indicators. */
export const TEXT_CONTRAST = 4.5;
export const RING_CONTRAST = 3;

const STEP = 0.02;

function parseHex(value: string | undefined): Rgb | null {
  const match = /^#([0-9a-f]{6})$/i.exec(value?.trim() ?? "");
  if (!match) return null;
  const n = Number.parseInt(match[1], 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

function toHex(rgb: Rgb): string {
  return `#${rgb.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function mix(from: Rgb, to: Rgb, amount: number): Rgb {
  const channel = (i: number) =>
    Math.round(from[i] + (to[i] - from[i]) * amount);
  return [channel(0), channel(1), channel(2)];
}

/** Moves `color` toward `target` just far enough to reach `minimum` on every
 *  surface, or all the way when that is out of reach. */
function reachContrast(
  color: Rgb,
  target: Rgb,
  surfaces: readonly Rgb[],
  minimum: number,
): Rgb {
  for (let amount = 0; amount < 1; amount += STEP) {
    const candidate = mix(color, target, amount);
    if (surfaces.every((s) => contrast(candidate, s) >= minimum))
      return candidate;
  }
  return target;
}

/** Text and focus rings of a theme, corrected where the palette is too faint
 *  to read. Colors that are not `#rrggbb` are left alone. */
export function readableColors(colors: ThemeColors): ThemeColors {
  const original = parseHex(colors.foreground);
  const background = parseHex(colors.background);
  if (!original || !background) return colors;
  const card = parseHex(colors.card) ?? background;
  // The header and status bar tone, see `--frame` in globals.css.
  const frame = mix(card, original, 0.03);
  const surfaces = [background, card, frame];
  const extreme: Rgb =
    luminance(original) > luminance(background) ? [255, 255, 255] : [0, 0, 0];
  const foreground = reachContrast(original, extreme, surfaces, TEXT_CONTRAST);
  const fix = (value: string | undefined, minimum: number, target: Rgb) => {
    const color = parseHex(value);
    return color
      ? toHex(reachContrast(color, target, surfaces, minimum))
      : value;
  };
  return {
    ...colors,
    foreground: toHex(foreground),
    cardForeground: fix(colors.cardForeground, TEXT_CONTRAST, extreme),
    sidebarForeground: fix(colors.sidebarForeground, TEXT_CONTRAST, extreme),
    mutedForeground: fix(colors.mutedForeground, TEXT_CONTRAST, foreground),
    ring: fix(colors.ring, RING_CONTRAST, foreground),
  };
}
