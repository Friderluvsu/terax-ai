import { describe, expect, it } from "vitest";
import { SmoothScroll } from "./SmoothScroll";

const ROWS = 4;
const COLS = 2;
const BYTES = COLS * 16;

/** A viewport whose every row holds its line number. */
function frame(origin: number, overrides: { epoch?: number } = {}) {
  const cells = new Uint8Array(ROWS * BYTES);
  for (let row = 0; row < ROWS; row++)
    cells.fill(origin + row, row * BYTES, (row + 1) * BYTES);
  return {
    rows: ROWS,
    cols: COLS,
    epoch: 1,
    fullDamage: false,
    dirtyRanges: [{ start: 0, end: ROWS - 1 }],
    cells,
    ...overrides,
  };
}

function lines(cells: Uint8Array, rows: number): number[] {
  return Array.from({ length: rows }, (_, row) => cells[row * BYTES]);
}

function run(scroll: SmoothScroll, origin: number, start: number) {
  const tops: number[] = [];
  for (let step = 1; step < 60; step++) {
    const grid = scroll.next(frame(origin), origin, true, start + step * 16);
    if (!grid) return tops;
    expect(lines(grid.cells, grid.rows)).toEqual(
      Array.from({ length: grid.rows }, (_, i) => origin - grid.above + i),
    );
    expect(grid.offset).toBeGreaterThanOrEqual(0);
    expect(grid.offset + ROWS).toBeLessThanOrEqual(grid.rows);
    tops.push(origin - grid.above + grid.offset);
  }
  throw new Error("never settled");
}

describe("SmoothScroll", () => {
  it("glides back and forth through gapless rows", () => {
    const scroll = new SmoothScroll();
    expect(scroll.next(frame(20), 20, true, 0)).toBeNull();
    const up = run(scroll, 17, 0);
    expect(up.length).toBeGreaterThan(5);
    expect(up).toEqual([...up].sort((a, b) => b - a));
    expect(up[0]).toBeLessThan(20);
    expect(up[up.length - 1]).toBeCloseTo(17, 1);
    expect(scroll.moving).toBe(false);
    const down = run(scroll, 19, 2000);
    expect(down).toEqual([...down].sort((a, b) => a - b));
  });

  it("follows a target that keeps moving without jumping", () => {
    const scroll = new SmoothScroll();
    scroll.next(frame(50), 50, true, 0);
    let previous = 50;
    for (let step = 1; step <= 20; step++) {
      const origin = 50 - step;
      const grid = scroll.next(frame(origin), origin, true, step * 16);
      if (!grid) throw new Error("expected motion");
      const top = origin - grid.above + grid.offset;
      expect(top).toBeLessThan(previous);
      expect(previous - top).toBeLessThan(2);
      previous = top;
    }
  });

  it("starts a far jump at the nearest rows it still has", () => {
    const scroll = new SmoothScroll();
    scroll.next(frame(100), 100, true, 0);
    // Nothing connects line 100 with line 10.
    expect(scroll.next(frame(10), 10, true, 16)).toBeNull();
    expect(scroll.moving).toBe(false);
  });

  it("shows output and incomparable frames at once", () => {
    const scroll = new SmoothScroll();
    scroll.next(frame(20), 20, true, 0);
    expect(scroll.next(frame(21), 21, false, 16)).toBeNull();
    expect(scroll.next(frame(19, { epoch: 2 }), 19, true, 32)).toBeNull();
    expect(scroll.moving).toBe(false);
  });
});
