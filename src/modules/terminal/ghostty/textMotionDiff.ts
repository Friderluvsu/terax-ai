/** What a frame changed, found from the cell records alone (see gpuCells.ts). */

const CELL_WORDS = 4;
const GLYPH_MASK = 0x00ff_ffff;
const WIDE_LEAD = 1 << 30;

/** Cells `[start, end)` of one row that got text; `offset` counts those before it. */
export type AppearRun = {
  readonly row: number;
  readonly start: number;
  readonly end: number;
  readonly background: number;
  readonly offset: number;
  readonly count: number;
};

/** Cells of one row that lost their text. Glyph ids, 0 for the gaps. */
export type VanishRun = {
  readonly row: number;
  readonly start: number;
  readonly glyphs: readonly number[];
  readonly foreground: number;
};

export type GridChange = {
  /** Rows most of the old content moved up by. */
  readonly shift: number;
  /** The old row each row continues, negative for none. */
  readonly sources: readonly RowSource[];
  readonly appeared: readonly AppearRun[];
  readonly appearedCells: number;
  readonly vanished: readonly VanishRun[];
  readonly vanishedCells: number;
};

export type Grid = {
  readonly cols: number;
  readonly rows: number;
  /** Glyph id per cell; a wide glyph also fills the cell after its lead. */
  readonly glyphs: Uint32Array;
  readonly foregrounds: Uint32Array;
  readonly backgrounds: Uint32Array;
  /** One hash per row, 0 for an empty one. */
  readonly hashes: Uint32Array;
};

/** Copies the records' text and colors, into `reuse` when its size fits. */
export function readGrid(
  words: Uint32Array,
  cols: number,
  rows: number,
  reuse?: Grid | null,
): Grid {
  const size = cols * rows;
  const grid =
    reuse?.cols === cols && reuse.rows === rows
      ? reuse
      : {
          cols,
          rows,
          glyphs: new Uint32Array(size),
          foregrounds: new Uint32Array(size),
          backgrounds: new Uint32Array(size),
          hashes: new Uint32Array(rows),
        };
  const { glyphs, foregrounds, backgrounds, hashes } = grid;
  for (let row = 0; row < rows; row++) {
    let hash = 0;
    let wide = 0;
    for (let col = 0; col < cols; col++) {
      const cell = row * cols + col;
      const word = words[cell * CELL_WORDS];
      const glyph = word & GLYPH_MASK;
      glyphs[cell] = glyph || wide;
      wide = word & WIDE_LEAD ? glyph : 0;
      foregrounds[cell] = words[cell * CELL_WORDS + 1];
      backgrounds[cell] = words[cell * CELL_WORDS + 2];
      if (glyph) hash = (Math.imul(hash ^ glyph, 0x01000193) + col + 1) >>> 0;
    }
    hashes[row] = hash;
  }
  return grid;
}

/** How far output scrolled the old rows up; 0 when they did not move as a block. */
export function findShift(before: Uint32Array, after: Uint32Array): number {
  const rows = after.length;
  let changed = 0;
  for (let row = 0; row < rows; row++)
    if (after[row] && after[row] !== before[row]) changed++;
  if (changed < 2) return 0;
  let tried = 0;
  for (let row = 0; row < rows && tried < 4; row++) {
    if (!after[row] || after[row] === before[row]) continue;
    tried++;
    for (let from = row + 1; from < rows; from++) {
      if (before[from] !== after[row]) continue;
      const shift = from - row;
      let same = 0;
      let text = 0;
      for (let r = 0; r + shift < rows; r++) {
        const old = before[r + shift];
        // Rows that stayed put, such as an input box, say nothing against it.
        if (!old || after[r + shift] === old) continue;
        text++;
        if (after[r] === old) same++;
      }
      if (same * 2 > text) return shift;
    }
  }
  return 0;
}

/** `RowSource.row`: the row is new, everything on it has just been printed. */
const NEW_ROW = -1;
/** `RowSource.row`: redrawn with other text; nothing on it moves. */
const REDRAWN = -2;
/** `RowSource.row`: continues a row that is no longer on the screen. */
const GONE_ROW = -3;

/** The old row a row continues, and how many cells its text moved right. */
export type RowSource = {
  readonly row: number;
  readonly offset: number;
  /** The text itself, when it had already left the screen. */
  readonly gone?: Uint32Array;
};

/** How far an edited row is looked for: a paragraph gets a blank line above it,
 *  or loses its `**` markers once they are parsed. */
const SEARCH_ROWS = 4;
const SEARCH_COLUMNS = 4;
/** Rows looked for per frame; a frame that edits more is a redraw anyway. */
const MAX_SEARCHES = 16;

function textCells(grid: Grid, row: number): number {
  let count = 0;
  for (let cell = row * grid.cols; cell < (row + 1) * grid.cols; cell++)
    if (grid.glyphs[cell]) count++;
  return count;
}

/** Cells of `row` whose text was `offset` cells to the left in the old row. */
function sameCells(
  before: Grid,
  oldRow: number,
  after: Grid,
  row: number,
  offset: number,
): number {
  const { cols } = after;
  const from = Math.max(0, offset);
  const to = Math.min(cols, cols + offset);
  let same = 0;
  for (let col = from; col < to; col++) {
    const glyph = after.glyphs[row * cols + col];
    if (glyph && glyph === before.glyphs[oldRow * cols + col - offset]) same++;
  }
  return same;
}

function findEdited(
  before: Grid,
  after: Grid,
  row: number,
  shift: number,
): RowSource | null {
  const text = textCells(after, row);
  let best: RowSource | null = null;
  let most = 0;
  const consider = (source: number, offset: number): boolean => {
    if (source < 0 || source >= after.rows || !before.hashes[source])
      return false;
    const same = sameCells(before, source, after, row, offset);
    if (same > most && same * 2 >= Math.min(text, textCells(before, source))) {
      most = same;
      best = { row: source, offset };
    }
    // Only appended to, or the reverse: no better match can exist.
    return same === text;
  };
  if (shift > 0 && consider(row + shift, 0)) return best;
  for (let distance = 0; distance <= SEARCH_ROWS; distance++)
    if (consider(row - distance, 0) || consider(row + distance, 0)) return best;
  if (best) return best;
  for (let distance = 0; distance <= SEARCH_ROWS; distance++)
    for (let offset = -SEARCH_COLUMNS; offset <= SEARCH_COLUMNS; offset++)
      if (offset !== 0) {
        consider(row - distance, offset);
        consider(row + distance, offset);
      }
  return best;
}

/**
 * The old row each row continues. Programs scroll one part of the screen and
 * leave another, such as an input box, where it is, and rewrite the paragraph
 * they are writing, so every row is looked for on its own.
 */
export function rowSources(
  before: Grid,
  after: Grid,
  shift: number,
  memory: CellMemory | null = null,
  now = 0,
): RowSource[] {
  const { rows } = after;
  const places = new Map<number, number>();
  for (let row = 0; row < rows; row++)
    if (before.hashes[row]) places.set(before.hashes[row], row);
  let searches = 0;
  return Array.from({ length: rows }, (_, row) => {
    const hash = after.hashes[row];
    if (hash === 0 || hash === before.hashes[row]) return { row, offset: 0 };
    const moved = row + shift;
    if (shift > 0 && moved < rows && before.hashes[moved] === hash)
      return { row: moved, offset: 0 };
    const elsewhere = places.get(hash);
    if (elsewhere !== undefined) return { row: elsewhere, offset: 0 };
    const search = searches++ < MAX_SEARCHES;
    const known = search
      ? (findEdited(before, after, row, shift) ??
        memory?.findGone(after, row, now))
      : null;
    if (known) return known;
    const fresh = shift > 0 || before.hashes[row] === 0;
    return { row: fresh ? NEW_ROW : REDRAWN, offset: 0 };
  });
}

/** Text erased and printed again this soon was redrawn, not written. */
const REDRAW_MS = 1500;

/** Rows remembered after they left the screen. */
const MAX_GONE = 32;

/**
 * What was on the screen a moment ago, to tell a redraw or a blink from new
 * text: what each empty cell last held, and the rows that disappeared.
 */
export class CellMemory {
  private glyphs = new Uint32Array(0);
  private times = new Float64Array(0);
  private spareGlyphs = new Uint32Array(0);
  private spareTimes = new Float64Array(0);
  private gone: { text: Uint32Array; cells: number; at: number }[] = [];

  returns(cell: number, glyph: number, now: number): boolean {
    return this.glyphs[cell] === glyph && now - this.times[cell] < REDRAW_MS;
  }

  /** A row that disappeared recently and shares most of its text with `row`. */
  findGone(grid: Grid, row: number, now: number): RowSource | null {
    const { cols } = grid;
    const text = textCells(grid, row);
    const from = row * cols;
    for (const { text: old, cells, at } of this.gone) {
      if (old.length !== cols || now - at > REDRAW_MS) continue;
      for (let step = 0; step <= 2 * SEARCH_COLUMNS; step++) {
        // 0, -1, 1, -2, 2 and so on: most likely in place, or without markers.
        const offset = step % 2 ? -(step + 1) / 2 : step / 2;
        let same = 0;
        for (let col = 0; col < cols; col++) {
          const glyph = grid.glyphs[from + col];
          if (glyph && glyph === old[col - offset]) same++;
        }
        if (same * 2 >= Math.min(text, cells))
          return { row: GONE_ROW, offset, gone: old };
      }
    }
    return null;
  }

  private rememberGone(
    before: Grid,
    after: Grid,
    sources: readonly RowSource[],
    now: number,
  ): void {
    const kept = new Set<number>();
    sources.forEach((source, row) => {
      if (after.hashes[row]) kept.add(source.row);
    });
    this.gone = this.gone.filter(({ at }) => now - at <= REDRAW_MS);
    for (let row = 0; row < before.rows; row++) {
      if (!before.hashes[row] || kept.has(row)) continue;
      const start = row * before.cols;
      this.gone.unshift({
        text: before.glyphs.slice(start, start + before.cols),
        cells: textCells(before, row),
        at: now,
      });
    }
    this.gone.length = Math.min(this.gone.length, MAX_GONE);
  }

  /** Call after the frame was compared; rows carry their memory along. */
  update(
    before: Grid,
    after: Grid,
    sources: readonly RowSource[],
    now: number,
  ): void {
    this.rememberGone(before, after, sources, now);
    const size = after.glyphs.length;
    if (this.glyphs.length !== size) {
      this.glyphs = new Uint32Array(size);
      this.times = new Float64Array(size);
      this.spareGlyphs = new Uint32Array(size);
      this.spareTimes = new Float64Array(size);
    }
    const { cols } = after;
    sources.forEach(({ row: source, offset }, row) => {
      const from = (source >= 0 ? source : row) * cols;
      for (let col = 0; col < cols; col++) {
        const cell = row * cols + col;
        const was = Math.min(cols - 1, Math.max(0, col - offset));
        const old = before.glyphs[from + was];
        const empty = after.glyphs[cell] === 0;
        this.spareGlyphs[cell] = empty ? old || this.glyphs[from + was] : 0;
        this.spareTimes[cell] = old ? now : this.times[from + was];
      }
    });
    [this.glyphs, this.spareGlyphs] = [this.spareGlyphs, this.glyphs];
    [this.times, this.spareTimes] = [this.spareTimes, this.times];
  }
}

/** Glyphs compared to tell whether a word was already on its row. */
const WORD_CELLS = 6;

/** Whether the old row holds the text that starts at `start` anywhere. */
function rowHas(
  old: Uint32Array,
  oldStart: number,
  cols: number,
  glyphs: Uint32Array,
  start: number,
  length: number,
): boolean {
  const size = Math.min(WORD_CELLS, length);
  for (let col = 0; col + size <= cols; col++) {
    let i = 0;
    while (i < size && old[oldStart + col + i] === glyphs[start + i]) i++;
    if (i === size) return true;
  }
  return false;
}

/** Shorter pieces that nobody typed are spinners, bullets and counters. */
const MIN_OUTPUT_CELLS = 3;

/**
 * `typed` means the change answers a key press: then single characters count,
 * and so does erased text. Programs erase and print all the time to redraw.
 */
export function diffGrid(
  before: Grid,
  after: Grid,
  typed: boolean,
  memory: CellMemory | null = null,
  now = 0,
  /** Glyphs that always show at once. */
  still: (glyph: number) => boolean = () => false,
): GridChange {
  const { cols, rows } = after;
  const shift = findShift(before.hashes, after.hashes);
  const sources = rowSources(before, after, shift, memory, now);
  const appeared: AppearRun[] = [];
  const vanished: VanishRun[] = [];
  let appearedCells = 0;
  let vanishedCells = 0;
  for (let row = 0; row < rows; row++) {
    const { row: source, offset: movedBy, gone: left } = sources[row];
    if (source === REDRAWN) continue;
    if (source >= 0 && before.hashes[source] === after.hashes[row]) continue;
    const oldRow = source * cols;
    let start = -1;
    let end = 0;
    let count = 0;
    let background = 0;
    const flush = () => {
      const output = start >= 0 && !typed;
      // A table that widens its columns moves each word by its own distance.
      const known =
        output &&
        (left
          ? rowHas(left, 0, cols, after.glyphs, row * cols + start, end - start)
          : source >= 0 &&
            rowHas(
              before.glyphs,
              oldRow,
              cols,
              after.glyphs,
              row * cols + start,
              end - start,
            ));
      if (start >= 0 && !known && (typed || count >= MIN_OUTPUT_CELLS)) {
        const offset = appearedCells;
        appeared.push({ row, start, end, background, offset, count });
        appearedCells += count;
      }
      start = -1;
      count = 0;
    };
    let goneStart = -1;
    const gone: number[] = [];
    for (let col = 0; col < cols; col++) {
      const cell = row * cols + col;
      const glyph = after.glyphs[cell];
      const was = col - movedBy;
      let old = 0;
      if (was >= 0 && was < cols) {
        if (left) old = left[was];
        else if (source >= 0) old = before.glyphs[oldRow + was];
      }
      if (
        glyph &&
        !old &&
        !still(glyph) &&
        !memory?.returns(cell, glyph, now)
      ) {
        const color = after.backgrounds[cell];
        if (start >= 0 && color !== background) flush();
        if (start < 0) {
          start = col;
          background = color;
        }
        end = col + 1;
        count++;
      } else if (glyph) {
        // Text that stays must not be covered.
        flush();
      }
      if (typed && source === row && movedBy === 0 && old && !glyph) {
        if (goneStart < 0) goneStart = col;
        while (gone.length < col - goneStart) gone.push(0);
        gone.push(old);
        vanishedCells++;
      }
    }
    flush();
    if (goneStart >= 0)
      vanished.push({
        row,
        start: goneStart,
        glyphs: gone,
        foreground: before.foregrounds[oldRow + goneStart],
      });
  }
  return { shift, sources, appeared, appearedCells, vanished, vanishedCells };
}

/** Typed characters move together; more of them come in as a wave. */
const TYPED_CELLS = 3;
const WAVE_PER_CELL_MS = 6;
const WAVE_PEAK_CELLS = 40;
const WAVE_MIN_MS = 80;

/**
 * How long the wave takes to pass `cells` characters. Short texts are read in
 * at a steady pace; past the peak, the more there is the less time it takes.
 */
export function waveMs(cells: number): number {
  if (cells <= TYPED_CELLS) return 0;
  const peak = WAVE_PER_CELL_MS * WAVE_PEAK_CELLS;
  return cells <= WAVE_PEAK_CELLS
    ? cells * WAVE_PER_CELL_MS
    : Math.max(WAVE_MIN_MS, peak * Math.sqrt(WAVE_PEAK_CELLS / cells));
}
