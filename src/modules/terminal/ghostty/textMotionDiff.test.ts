import { describe, expect, it } from "vitest";
import {
  CellMemory,
  diffGrid,
  readGrid,
  rowSources,
  waveMs,
} from "./textMotionDiff";

const COLS = 12;

/** One record per cell: glyph id = char code, fixed colors. */
function cells(lines: string[], background = 0xff000000): Uint32Array {
  const words = new Uint32Array(lines.length * COLS * 4);
  lines.forEach((line, row) => {
    for (let col = 0; col < COLS; col++) {
      const base = (row * COLS + col) * 4;
      const char = line[col] ?? " ";
      words[base] = char === " " ? 0 : char.charCodeAt(0);
      words[base + 1] = 0xffffffff;
      words[base + 2] = background;
    }
  });
  return words;
}

function change(before: string[], after: string[], typed = true) {
  return diffGrid(
    readGrid(cells(before), COLS, before.length),
    readGrid(cells(after), COLS, after.length),
    typed,
  );
}

describe("terminal text motion", () => {
  it("finds a typed and a deleted character", () => {
    const typed = change(["$ l", ""], ["$ ls", ""]);
    expect(typed.appeared).toMatchObject([
      { row: 0, start: 3, end: 4, count: 1 },
    ]);
    expect(typed.vanished).toEqual([]);

    const deleted = change(["$ ls", ""], ["$ l", ""]);
    expect(deleted.appeared).toEqual([]);
    expect(deleted.vanished).toMatchObject([
      { row: 0, start: 3, glyphs: ["s".charCodeAt(0)] },
    ]);
  });

  it("covers a pasted text once per row, in reading order", () => {
    const { appeared, appearedCells } = change(["$", ""], ["$ ab cd", "ef gh"]);
    expect(appeared).toMatchObject([
      { row: 0, start: 2, end: 7, offset: 0, count: 4 },
      { row: 1, start: 0, end: 5, offset: 4, count: 4 },
    ]);
    expect(appearedCells).toBe(8);
  });

  it("animates only the new rows when output scrolls", () => {
    const { shift, appeared, vanished } = change(
      ["one", "two", "three", "$ x"],
      ["two", "three", "$ x", "out"],
    );
    expect(shift).toBe(1);
    expect(appeared).toMatchObject([{ row: 3, start: 0, end: 3 }]);
    expect(vanished).toMatchObject([]);
  });

  it("never covers text that stays, and ignores replaced characters", () => {
    expect(change(["a c"], ["abc"]).appeared).toMatchObject([
      { start: 1, end: 2 },
    ]);
    expect(change(["|"], ["/"])).toMatchObject({ appeared: [], vanished: [] });
  });

  it("treats the second half of a wide glyph as text", () => {
    const words = cells(["", ""]);
    words[0] = 0x4e00 | (1 << 30);
    const after = readGrid(words, COLS, 2);
    const { appeared } = diffGrid(
      readGrid(cells(["", ""]), COLS, 2),
      after,
      true,
    );
    expect(appeared).toMatchObject([{ start: 0, end: 2 }]);
  });

  it("leaves a fixed input box alone while the text above it scrolls", () => {
    const { shift, appeared, vanished } = change(
      ["one", "two", "three", "> ask", "status 1"],
      ["two", "three", "four", "> ask", "status 2"],
      false,
    );
    expect(shift).toBe(1);
    expect(appeared).toMatchObject([{ row: 2, start: 0, end: 4 }]);
    expect(vanished).toEqual([]);
  });

  it("does not animate spinners, redrawn rows or what a program erases", () => {
    expect(change(["  work"], ["* work"], false).appeared).toEqual([]);
    expect(change(["12 tokens"], ["done"], false).appeared).toEqual([]);
    expect(change(["a long row"], [""], false).vanished).toEqual([]);
    expect(change(["Hello wor"], ["Hello world"], false).appeared).toEqual([]);
    expect(change(["Hello"], ["Hello world"], false).appeared).toMatchObject([
      { start: 6, end: 11 },
    ]);
  });

  it("does not repeat a paragraph that moved, grew or lost its markers", () => {
    const lower = change(
      ["title", "the model", ""],
      ["title", "", "the model 33"],
      false,
    );
    expect(lower.appeared).toEqual([]);
    const longer = change(["the", ""], ["", "the model"], false);
    expect(longer.appeared).toMatchObject([{ row: 1, start: 4, end: 9 }]);
    const parsed = change(["**model", ""], ["model", ""], false);
    expect(parsed.appeared).toEqual([]);
    const both = change(["**model", ""], ["", "model 33 is"], false);
    expect(both.appeared).toMatchObject([{ row: 1, start: 6, end: 11 }]);
  });

  it("does not repeat words when a table widens its columns", () => {
    expect(change(["ab  cdef"], ["ab     cdef"], false).appeared).toEqual([]);
    expect(change(["Year Made"], ["Year   Made"], false).appeared).toEqual([]);
  });

  it("recognizes text that was erased and printed again", () => {
    const text = readGrid(cells(["status ok"]), COLS, 1);
    const blank = readGrid(cells([""]), COLS, 1);
    const memory = new CellMemory();
    memory.update(text, blank, rowSources(text, blank, 0), 1000);
    const again = (now: number) =>
      diffGrid(blank, text, false, memory, now).appearedCells;
    expect(again(1200)).toBe(0);
    expect(again(9000)).toBe(8);
  });

  it("recognizes a paragraph that comes back on another row", () => {
    const grid = (lines: string[]) => readGrid(cells(lines), COLS, 3);
    const first = grid(["the model", "", ""]);
    const erased = grid(["", "", ""]);
    const memory = new CellMemory();
    memory.update(first, erased, rowSources(first, erased, 0), 1000);
    const back = grid(["", "", "the model 33"]);
    const at = (now: number) => diffGrid(erased, back, false, memory, now);
    expect(at(1100).appeared).toEqual([]);
    expect(at(9000).appearedCells).toBe(10);
  });

  it("shows still glyphs at once and does not cover them", () => {
    const before = readGrid(cells([""]), COLS, 1);
    const after = readGrid(cells(["|abc|def|"]), COLS, 1);
    const bar = "|".charCodeAt(0);
    expect(
      diffGrid(before, after, false, null, 0, (glyph) => glyph === bar)
        .appeared,
    ).toMatchObject([
      { start: 1, end: 4 },
      { start: 5, end: 8 },
    ]);
  });

  it("reuses a grid of the same size and only that", () => {
    const first = readGrid(cells(["a", ""]), COLS, 2);
    expect(readGrid(cells(["b", ""]), COLS, 2, first)).toBe(first);
    expect(first.glyphs[0]).toBe("b".charCodeAt(0));
    expect(first.hashes[1]).toBe(0);
    expect(readGrid(cells(["b"]), COLS, 1, first)).not.toBe(first);
  });

  it("gets faster per character and then overall as texts grow", () => {
    expect(waveMs(1)).toBe(0);
    expect(waveMs(20)).toBeLessThan(waveMs(40));
    for (const [small, large] of [
      [40, 100],
      [100, 300],
    ]) {
      expect(waveMs(large)).toBeLessThan(waveMs(small));
    }
    expect(waveMs(100_000)).toBe(80);
  });
});
