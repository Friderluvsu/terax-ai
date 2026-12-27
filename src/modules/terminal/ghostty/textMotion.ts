import { usePreferencesStore } from "@/modules/settings/preferences";
import type { TerminalCellReader } from "./core/packedCells";
import type { GhosttyGpuFrame, GhosttyGpuGlyph } from "./GhosttyTerminalModel";
import type { TerminalFontSpec } from "./gpu/terminalVisuals";
import {
  CellMemory,
  diffGrid,
  type Grid,
  type GridChange,
  type RowSource,
  readGrid,
  waveMs,
} from "./textMotionDiff";

/**
 * Terminal text that rises into its line where it is printed and sinks away
 * where it is erased. The renderer is not involved: a piece of background hides
 * the new text while a copy of it moves into place, then both dissolve into the
 * real one. They are a few short-lived elements, so an idle terminal costs
 * nothing.
 */

const RISE_MS = 220;
const SINK_MS = 140;
const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
/** Texts up to this length move character by character, longer ones by row. */
const PER_CHARACTER = 120;
/** A change this soon after a key press is taken for its echo. */
const TYPED_MS = 300;
/** Past this the screen is changing faster than anyone reads. */
const MAX_LIVE = 320;
const LOAD_WINDOW_MS = 250;
const MAX_LOAD_SCREENS = 1.5;

export type TextMotionHost = {
  readonly root: HTMLElement;
  readonly cell: {
    readonly width: number;
    readonly height: number;
    readonly baseline?: number;
  };
  readonly shiftY: number;
  readonly font: TerminalFontSpec;
  /** Whether the view is scrolled back into history. */
  readonly scrolled: () => boolean;
  readonly cursor: () => { readonly x: number; readonly y: number };
};

type MotionFrame = Pick<
  GhosttyGpuFrame,
  | "cols"
  | "rows"
  | "epoch"
  | "fullDamage"
  | "dirtyRanges"
  | "cells"
  | "newGlyphs"
>;

/** An element over the text, and the cells it was made for. */
type Piece = {
  row: number;
  start: number;
  /** Glyph and color per cell; empty cells for erased text. */
  readonly cells: Uint32Array;
  /** The rising copy and its glyphs and colors; null for a bare cover or erased text. */
  copy: { readonly element: HTMLElement; look: Uint32Array } | null;
};

type State = {
  grid: Grid | null;
  /** The grid before that, for its memory. */
  spare: Grid | null;
  epoch: number;
  readonly glyphs: Map<number, { text: string; style: number }>;
  readonly layer: HTMLDivElement;
  readonly live: Map<HTMLElement, Piece>;
  readonly memory: CellMemory;
  load: number;
  loadAt: number;
  scrolled: boolean;
  typedAt: number;
};

const states = new WeakMap<HTMLElement, State>();
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const measure = document.createElement("canvas").getContext("2d");

function enabled(): boolean {
  return (
    usePreferencesStore.getState().terminalTextAnimation &&
    !reducedMotion.matches
  );
}

function rgba(word: number): string {
  return `rgb(${word & 255} ${(word >>> 8) & 255} ${(word >>> 16) & 255} / ${(word >>> 24) / 255})`;
}

function stateFor(root: HTMLElement): State {
  const known = states.get(root);
  if (known) return known;
  const layer = document.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  layer.dataset.textMotion = "";
  layer.style.cssText =
    "position:absolute;inset:0;overflow:hidden;pointer-events:none;white-space:pre";
  root.prepend(layer);
  const state: State = {
    grid: null,
    spare: null,
    epoch: -1,
    glyphs: new Map(),
    layer,
    live: new Map(),
    memory: new CellMemory(),
    load: 0,
    loadAt: 0,
    scrolled: false,
    typedAt: 0,
  };
  root.addEventListener(
    "keydown",
    () => {
      state.typedAt = performance.now();
    },
    { capture: true, passive: true },
  );
  states.set(root, state);
  return state;
}

const FLAG_BOLD = 1;
const FLAG_ITALIC = 2;
const FLAG_INVERSE = 16;
const FLAG_INVISIBLE = 32;
const FLAG_FAINT = 128;

/** `0xRRGGBB` to the `[r, g, b, a]` byte order of a GPU cell record. */
function recordColor(rgb: number, alpha: number): number {
  return (
    ((alpha << 24) |
      ((rgb & 0xff) << 16) |
      (rgb & 0xff00) |
      ((rgb >>> 16) & 0xff)) >>>
    0
  );
}

const revisions = new WeakMap<HTMLElement, number>();
let records = new Uint32Array(0);

/**
 * The same for the WebGL fallback, whose cells hold code points instead of
 * glyph ids: writes them as GPU records with the code point (and style) as id.
 */
export function textMotionCells(
  host: TextMotionHost,
  cells: () => TerminalCellReader,
  cols: number,
  rows: number,
  revision: number,
): void {
  const { root } = host;
  if (enabled() && revisions.get(root) === revision) return;
  revisions.set(root, revision);
  const size = cols * rows;
  const glyphs = new Map<number, GhosttyGpuGlyph>();
  if (enabled()) {
    const reader = cells();
    if (reader.length !== size) return;
    if (records.length < size * 4) records = new Uint32Array(size * 4);
    const known = stateFor(root).glyphs;
    for (let i = 0; i < size; i++) {
      const flags = reader.flags(i);
      const codepoint = reader.codepoint(i);
      const drawn =
        codepoint > 32 && reader.width(i) > 0 && (flags & FLAG_INVISIBLE) === 0;
      const style = (flags & FLAG_BOLD ? 1 : 0) | (flags & FLAG_ITALIC ? 2 : 0);
      const id = drawn ? codepoint | (style << 21) : 0;
      if (id && !known.has(id) && !glyphs.has(id))
        glyphs.set(id, { id, style, text: String.fromCodePoint(codepoint) });
      const inverse = (flags & FLAG_INVERSE) !== 0;
      const front = reader.foregroundPacked(i);
      const back = reader.backgroundPacked(i);
      records[i * 4] = drawn && reader.width(i) === 2 ? id | (1 << 30) : id;
      records[i * 4 + 1] = recordColor(
        inverse ? back : front,
        flags & FLAG_FAINT ? 128 : 255,
      );
      records[i * 4 + 2] = recordColor(inverse ? front : back, 255);
    }
  }
  textMotionFrame(host, {
    cols,
    rows,
    epoch: 0,
    fullDamage: false,
    dirtyRanges: [{ start: 0, end: rows - 1 }],
    cells: new Uint8Array(records.buffer, 0, size * 16),
    newGlyphs: [...glyphs.values()],
  });
}

function clear(state: State): void {
  state.layer.replaceChildren();
  state.live.clear();
}

/** Called with every prepared frame while its borrowed cells are still valid. */
export function textMotionFrame(
  host: TextMotionHost,
  frame: MotionFrame,
): void {
  const { root } = host;
  if (!enabled()) {
    const state = states.get(root);
    if (state) {
      state.layer.remove();
      states.delete(root);
    }
    return;
  }
  const state = stateFor(root);
  if (frame.epoch !== state.epoch) state.glyphs.clear();
  for (const { id, text, style } of frame.newGlyphs)
    state.glyphs.set(id, { text, style });
  if (state.grid && !frame.fullDamage && frame.dirtyRanges.length === 0) return;

  const { cols, rows, cells } = frame;
  const words = new Uint32Array(
    cells.buffer,
    cells.byteOffset,
    cols * rows * 4,
  );
  const before = state.grid;
  const after = readGrid(words, cols, rows, state.spare);
  const comparable =
    before !== null &&
    !frame.fullDamage &&
    frame.epoch === state.epoch &&
    before.cols === cols &&
    before.rows === rows;
  state.grid = after;
  state.spare = before;
  state.epoch = frame.epoch;
  if (!comparable) {
    clear(state);
    return;
  }
  const now = performance.now();
  const typed = now - state.typedAt < TYPED_MS;
  // Frames, icons and emoji are not letters: a copy would not match them.
  const still = (id: number) => {
    const glyph = state.glyphs.get(id);
    return !glyph || !isPlainText(glyph.text);
  };
  let change = diffGrid(before, after, typed, state.memory, now, still);
  state.memory.update(before, after, change.sources, now);
  if (change.appearedCells === 0 && typed)
    change = withTypedOver(change, before, after, host.cursor());
  // Moving through history is not output, and neither is returning from it.
  const scrolled = host.scrolled();
  const moved = scrolled || state.scrolled;
  state.scrolled = scrolled;
  if (moved) {
    clear(state);
    return;
  }
  followText(state, after, change.sources, host.cell);
  const cellsChanged = change.appearedCells + change.vanishedCells;
  if (cellsChanged === 0) return;
  state.load =
    state.load * Math.exp((state.loadAt - now) / LOAD_WINDOW_MS) + cellsChanged;
  state.loadAt = now;
  const pieces =
    (change.appearedCells <= PER_CHARACTER
      ? change.appearedCells
      : change.appeared.length) + change.vanished.length;
  if (
    state.load > cols * rows * MAX_LOAD_SCREENS ||
    state.live.size + pieces > MAX_LIVE
  )
    return;
  show(state, host, change, after);
}

/**
 * Glyph and background of cells `[start, end)` of a row. Programs color a word
 * right after printing it; that alone does not stop it.
 */
function cellsOf(grid: Grid, row: number, start: number, end: number) {
  const from = row * grid.cols + start;
  const to = row * grid.cols + end;
  const cells = new Uint32Array((end - start) * 2);
  cells.set(grid.glyphs.subarray(from, to));
  cells.set(grid.backgrounds.subarray(from, to), end - start);
  return cells;
}

/** Glyph (which carries the style) and color of cells `[start, end)` of a row. */
function lookOf(grid: Grid, row: number, start: number, end: number) {
  const from = row * grid.cols + start;
  const to = row * grid.cols + end;
  const look = new Uint32Array((end - start) * 2);
  look.set(grid.glyphs.subarray(from, to));
  look.set(grid.foregrounds.subarray(from, to), end - start);
  return look;
}

/**
 * A shell prints what is typed in the default color and highlights it a moment later. The
 * copy takes that over, or it would show the old color over the new one until it is gone.
 */
function restyle(state: State, piece: Piece, grid: Grid): void {
  const { copy, row, start } = piece;
  if (!copy) return;
  const end = start + piece.cells.length / 2;
  const look = lookOf(grid, row, start, end);
  if (look.every((word, index) => word === copy.look[index])) return;
  copy.look = look;
  const base = row * grid.cols;
  const spans = copyText(
    state,
    grid.glyphs,
    (cell) => grid.foregrounds[cell],
    base + start,
    base + end,
  );
  if (spans) copy.element.replaceChildren(...spans.map(spanElement));
}

/** The same letter, whatever its style: a word may turn bold as it lands. */
function sameLetter(state: State, a: number, b: number): boolean {
  if (a === b) return true;
  const text = state.glyphs.get(a)?.text;
  return text !== undefined && text === state.glyphs.get(b)?.text;
}

function covers(
  state: State,
  piece: Piece,
  grid: Grid,
  row: number,
  start: number,
): boolean {
  const length = piece.cells.length / 2;
  if (start < 0 || start + length > grid.cols) return false;
  const from = row * grid.cols + start;
  for (let i = 0; i < length; i++) {
    if (
      !sameLetter(state, grid.glyphs[from + i], piece.cells[i]) ||
      grid.backgrounds[from + i] !== piece.cells[length + i]
    )
      return false;
  }
  return true;
}

/**
 * Keeps every piece over the text it belongs to, wherever that moved. One whose
 * text was changed goes at once: it would show the old text over the new.
 */
function followText(
  state: State,
  grid: Grid,
  sources: readonly RowSource[],
  cell: TextMotionHost["cell"],
): void {
  if (state.live.size === 0) return;
  const places = new Map<number, { row: number; offset: number }>();
  sources.forEach((source, row) => {
    if (source.row >= 0) places.set(source.row, { row, offset: source.offset });
  });
  for (const [element, piece] of state.live) {
    const place = places.get(piece.row);
    const start = piece.start + (place?.offset ?? 0);
    if (!place || !covers(state, piece, grid, place.row, start)) {
      state.live.delete(element);
      element.remove();
      continue;
    }
    if (place.row !== piece.row || place.offset !== 0) {
      const { style } = element;
      style.top = `${Number.parseFloat(style.top) + (place.row - piece.row) * cell.height}px`;
      style.left = `${start * cell.width}px`;
      piece.row = place.row;
      piece.start = start;
    }
    restyle(state, piece, grid);
  }
}

/**
 * A shell that suggests the rest of the line already shows the character before
 * it is typed; typing only recolors it. Counts that as text appearing.
 */
function withTypedOver(
  change: GridChange,
  before: Grid,
  after: Grid,
  cursor: { readonly x: number; readonly y: number },
): GridChange {
  const row = cursor.y;
  const start = cursor.x - 1;
  const cell = row * after.cols + start;
  if (start < 0 || !after.glyphs[cell]) return change;
  if (
    before.glyphs[cell] === after.glyphs[cell] &&
    before.foregrounds[cell] === after.foregrounds[cell]
  )
    return change;
  const background = after.backgrounds[cell];
  return {
    ...change,
    appeared: [{ row, start, end: start + 1, background, offset: 0, count: 1 }],
    appearedCells: 1,
  };
}

/** Moves text laid out by the DOM onto the renderer's baseline. */
function textStyle(host: TextMotionHost): string {
  const { font, cell } = host;
  const css = `${font.weight} ${font.size}px ${font.family}`;
  let spacing = 0;
  let shift = 0;
  if (measure) {
    measure.font = css;
    const text = measure.measureText("M");
    const ascent = text.fontBoundingBoxAscent;
    const descent = text.fontBoundingBoxDescent;
    spacing = cell.width - text.width;
    shift =
      (cell.baseline ?? 0) - ((cell.height - ascent - descent) / 2 + ascent);
  }
  return `position:absolute;left:0;top:${shift}px;font:${css};line-height:${cell.height}px;letter-spacing:${spacing}px;`;
}

/** Box drawing, icons and the like are drawn by the renderer, not the font. */
function isPlainText(text: string): boolean {
  const code = text.codePointAt(0) ?? 0;
  return code < 0x2500 || (code >= 0x2e80 && code < 0xe000);
}

type Span = { text: string; color: number; style: number };

/** The text of cells `[start, end)`; null if some of it cannot be copied. */
function copyText(
  state: State,
  glyphs: ArrayLike<number>,
  colors: (index: number) => number,
  start: number,
  end: number,
): Span[] | null {
  const spans: Span[] = [];
  for (let i = start; i < end; i++) {
    const glyph = state.glyphs.get(glyphs[i]);
    if (glyphs[i] && (!glyph || !isPlainText(glyph.text))) return null;
    const text = glyph?.text ?? " ";
    const color = colors(i);
    const style = glyph?.style ?? 0;
    const last = spans[spans.length - 1];
    if (
      last &&
      (text === " " || (last.color === color && last.style === style))
    )
      last.text += text;
    else spans.push({ text, color, style });
    // The second cell of a wide glyph repeats its id.
    if (glyph && glyphs[i + 1] === glyphs[i] && isWide(text)) i++;
  }
  return spans;
}

function spanElement({ text, color, style }: Span): HTMLElement {
  const span = document.createElement("span");
  span.textContent = text;
  span.style.color = rgba(color);
  if (style & 1) span.style.fontWeight = "bold";
  if (style & 2) span.style.fontStyle = "italic";
  return span;
}

function textElement(spans: readonly Span[], style: string): HTMLElement {
  const element = document.createElement("span");
  element.style.cssText = style;
  element.append(...spans.map(spanElement));
  return element;
}

function show(
  state: State,
  host: TextMotionHost,
  change: GridChange,
  grid: Grid,
): void {
  const { width, height } = host.cell;
  const style = textStyle(host);
  const batch = document.createDocumentFragment();
  const starts: (() => void)[] = [];

  const add = (
    row: number,
    start: number,
    length: number,
    spans: Span[] | null,
    background: string,
    rising: boolean,
  ) => {
    const box = document.createElement("div");
    box.style.cssText = `position:absolute;overflow:hidden;left:${start * width}px;top:${row * height - host.shiftY}px;width:${length * width}px;height:${height}px;background:${background}`;
    const text = spans && textElement(spans, style);
    if (text) box.append(text);
    batch.append(box);
    state.live.set(box, {
      row,
      start,
      cells: cellsOf(grid, row, start, start + length),
      copy:
        rising && text
          ? { element: text, look: lookOf(grid, row, start, start + length) }
          : null,
    });
    return { box, text };
  };
  const remove = (box: HTMLElement) => () => {
    state.live.delete(box);
    box.remove();
  };

  const total = change.appearedCells;
  const wave = waveMs(total);
  const rise = (
    row: number,
    start: number,
    end: number,
    background: number,
    delay: number,
  ) => {
    const base = row * grid.cols;
    const spans = copyText(
      state,
      grid.glyphs,
      (cell) => grid.foregrounds[cell],
      base + start,
      base + end,
    );
    const { box, text } = add(
      row,
      start,
      end - start,
      spans,
      rgba(background),
      true,
    );
    starts.push(() => {
      const timing = { duration: RISE_MS, delay, fill: "both" } as const;
      text?.animate(
        [
          { transform: "translateY(70%)", opacity: 0, easing: EASE },
          { transform: "none", opacity: 1, offset: 0.75 },
          { transform: "none", opacity: 1 },
        ],
        timing,
      );
      // Without a copy the cover itself fades; with one it waits for it.
      const cover = box.animate(
        [
          { opacity: 1 },
          { opacity: 1, offset: text ? 0.75 : 0 },
          { opacity: 0 },
        ],
        timing,
      );
      cover.onfinish = remove(box);
      cover.oncancel = remove(box);
    });
  };

  for (const { row, start, end, background, offset } of change.appeared) {
    if (total > PER_CHARACTER) {
      rise(row, start, end, background, (offset / total) * wave);
      continue;
    }
    const base = row * grid.cols;
    let index = offset;
    for (let col = start; col < end; col++) {
      const id = grid.glyphs[base + col];
      if (!id) continue;
      const wide =
        col + 1 < end &&
        grid.glyphs[base + col + 1] === id &&
        isWide(state.glyphs.get(id)?.text ?? "");
      rise(row, col, col + (wide ? 2 : 1), background, (index / total) * wave);
      index += wide ? 2 : 1;
      if (wide) col++;
    }
  }

  // Erased rows that scrolled away have no place left to sink from.
  if (change.shift === 0) {
    for (const { row, start, glyphs, foreground } of change.vanished) {
      const spans = copyText(state, glyphs, () => foreground, 0, glyphs.length);
      if (!spans) continue;
      const { box, text } = add(
        row,
        start,
        glyphs.length,
        spans,
        "none",
        false,
      );
      starts.push(() => {
        const sink = text?.animate(
          [
            { transform: "none", opacity: 0.9 },
            { transform: "translateY(50%)", opacity: 0 },
          ],
          { duration: SINK_MS, easing: "ease-in", fill: "both" },
        );
        if (!sink) return;
        sink.onfinish = remove(box);
        sink.oncancel = remove(box);
      });
    }
  }
  state.layer.append(batch);
  for (const start of starts) start();
}

function isWide(text: string): boolean {
  return (text.codePointAt(0) ?? 0) >= 0x1100;
}
