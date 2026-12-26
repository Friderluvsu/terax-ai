import type { TerminalRowRange } from "../../backend/contracts";
import { CELL_RECORD_BYTES } from "./WebGpuCellBuffer";

type Frame = {
  readonly rows: number;
  readonly cols: number;
  readonly epoch: number;
  readonly fullDamage: boolean;
  readonly dirtyRanges: readonly TerminalRowRange[];
  readonly cells: Uint8Array;
};

/** A grid taller than the pane, and where the pane looks into it. */
export type ScrolledGrid = {
  readonly cells: Uint8Array;
  readonly rows: number;
  /** Rows before the first one of the model's viewport. */
  readonly above: number;
  /** Rows, with a fraction, hidden above the pane. */
  readonly offset: number;
};

/** The distance left shrinks by 1/e in this time. */
const EASE_MS = 40;
const DONE_ROWS = 0.02;
const MAX_STEP_MS = 34;

/**
 * Glides the view through history. The model scrolls by whole rows; this keeps
 * the rows it just left and draws them together with the new ones while the
 * view catches up.
 */
export class SmoothScroll {
  private last: Uint8Array<ArrayBuffer> | null = null;
  private rows = 0;
  private cols = 0;
  private epoch = -1;
  private origin = 0;
  /** The line at the top of the pane as drawn. */
  private position = 0;
  private drawnAt = 0;
  private readonly left = new Map<number, Uint8Array>();
  private tall = new Uint8Array(0);

  get moving(): boolean {
    return this.position !== this.origin;
  }

  reset(): void {
    this.last = null;
    this.left.clear();
    this.tall = new Uint8Array(0);
    this.position = this.origin;
  }

  /**
   * Takes the frame just consumed, whose first row is line `origin`. `glide` is
   * false for moves that should show at once, such as new output. Returns null
   * when the frame can be drawn as it is.
   */
  next(
    frame: Frame,
    origin: number,
    glide: boolean,
    now: number,
  ): ScrolledGrid | null {
    const bytes = frame.cols * CELL_RECORD_BYTES;
    const size = frame.rows * bytes;
    const comparable =
      this.last !== null &&
      !frame.fullDamage &&
      frame.rows === this.rows &&
      frame.cols === this.cols &&
      frame.epoch === this.epoch;
    const wasMoving = this.moving;
    if (!comparable || !glide) this.settle(origin);
    else if (origin !== this.origin) this.keepRows(origin, bytes);

    if (!comparable || !this.last) {
      this.last = frame.cells.slice(0, size);
    } else {
      for (const { start, end } of frame.dirtyRanges)
        this.last.set(
          frame.cells.subarray(start * bytes, (end + 1) * bytes),
          start * bytes,
        );
    }
    this.rows = frame.rows;
    this.cols = frame.cols;
    this.epoch = frame.epoch;
    if (!this.moving) return null;

    const elapsed = wasMoving ? Math.min(MAX_STEP_MS, now - this.drawnAt) : 16;
    this.drawnAt = now;
    const distance = this.origin - this.position;
    this.position += distance * (1 - Math.exp(-elapsed / EASE_MS));
    if (Math.abs(this.origin - this.position) < DONE_ROWS) {
      this.settle(origin);
      return null;
    }
    return this.compose(bytes);
  }

  private settle(origin: number): void {
    this.origin = origin;
    this.position = origin;
    this.left.clear();
  }

  /** Remembers the rows the viewport moves away from. */
  private keepRows(origin: number, bytes: number): void {
    const last = this.last;
    if (!last) return;
    for (let row = 0; row < this.rows; row++) {
      const line = this.origin + row;
      if (line < origin || line >= origin + this.rows)
        this.left.set(line, last.slice(row * bytes, (row + 1) * bytes));
    }
    this.origin = origin;
    // Only a gapless stretch can be drawn: start as far back as it reaches.
    const from = this.position;
    if (from < origin) {
      let top = origin;
      while (top > Math.floor(from) && this.left.has(top - 1)) top--;
      this.position = Math.max(from, top);
    } else {
      let bottom = origin + this.rows;
      const end = Math.ceil(from) + this.rows;
      while (bottom < end && this.left.has(bottom)) bottom++;
      this.position = Math.min(from, bottom - this.rows);
    }
    const first = Math.min(Math.floor(this.position), origin);
    const end = Math.max(Math.ceil(this.position), origin) + this.rows;
    for (const line of this.left.keys())
      if (line < first || line >= end) this.left.delete(line);
  }

  private compose(bytes: number): ScrolledGrid | null {
    const { last, origin, position } = this;
    if (!last) return null;
    const top = Math.min(Math.floor(position), origin);
    const rows = Math.max(Math.ceil(position), origin) + this.rows - top;
    const above = origin - top;
    if (this.tall.length < rows * bytes)
      this.tall = new Uint8Array(rows * bytes);
    this.tall.set(last, above * bytes);
    for (let row = 0; row < rows; row++) {
      if (row >= above && row < above + this.rows) continue;
      const kept = this.left.get(top + row);
      if (!kept) {
        this.settle(origin);
        return null;
      }
      this.tall.set(kept, row * bytes);
    }
    return {
      cells: this.tall.subarray(0, rows * bytes),
      rows,
      above,
      offset: position - top,
    };
  }
}
