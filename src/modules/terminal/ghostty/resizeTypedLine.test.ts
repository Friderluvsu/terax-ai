import { readFile } from "node:fs/promises";
import { TeraxGhostty } from "@terax/ghostty-core/adapted";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { RESIZE_REDRAW_WAIT_MS } from "./core/ResizePromptHold";
import { AdaptedGhosttyTerminalModel } from "./AdaptedGhosttyTerminalModel";

const encoder = new TextEncoder();
const PROMPT = "user@host ~ % ";
const TYPED = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

let core: TeraxGhostty;

beforeAll(async () => {
  const file = await readFile(
    new URL(
      "../../../../packages/ghostty-core/adapted/ghostty-vt.wasm",
      import.meta.url,
    ),
  );
  core = await TeraxGhostty.loadBytes(Uint8Array.from(file).buffer);
});

/**
 * A shell with `head` above its input line. On SIGWINCH it does what zsh does (recorded from
 * zsh 5.9): climb the rows its text took at the old width, erase down, print everything again.
 */
function shell(cols: number, rows: number, head = "", history = 3) {
  const model = new AdaptedGhosttyTerminalModel(core, {
    backend: "ghostty-webgpu",
    cols,
    rows,
  });
  const write = (text: string) => model.write(encoder.encode(text));
  const prompt = `\x1b]133;A\x07${head}${PROMPT}\x1b]133;B\x07`;
  for (let line = 1; line <= history; line++) write(`output ${line}\r\n`);
  write(prompt + TYPED);
  return {
    model,
    write,
    resize(next: number, nextRows = rows) {
      const typedRows = Math.floor(
        (PROMPT.length + TYPED.length - 1) / model.cols,
      );
      const up = typedRows + (head.match(/\n/g)?.length ?? 0);
      model.resize(next, nextRows);
      write(`${"\x1b[A".repeat(up)}\r\r\x1b[J${prompt}${TYPED}`);
    },
    text: () => model.readText(200).trim(),
  };
}

const lines = (count: number) =>
  Array.from({ length: count }, (_, i) => `output ${i + 1}`).join("\n");

describe("resizing while a command is being typed (real Ghostty core)", () => {
  it.each([
    ["one row becomes two", 100, 50, 10],
    ["two rows become one", 50, 100, 10],
    ["two rows become four", 50, 22, 12],
    ["four rows become two", 22, 50, 12],
  ])("%s without a second prompt or lost output", (_, from, to, rows) => {
    const { model, resize, text } = shell(from, rows);
    resize(to);
    expect(text()).toBe(`${lines(3)}\n${PROMPT}${TYPED}`);
    resize(from);
    expect(text()).toBe(`${lines(3)}\n${PROMPT}${TYPED}`);
    model.dispose();
  });

  it("keeps a prompt that spans several lines", () => {
    const head = "~/project main\r\n";
    const { model, resize, text } = shell(100, 12, head);
    for (const cols of [50, 30, 100]) {
      resize(cols);
      expect(text()).toBe(`${lines(3)}\n~/project main\n${PROMPT}${TYPED}`);
    }
    model.dispose();
  });

  it("keeps the scrollback when the prompt sits at the bottom", () => {
    const { model, resize, text } = shell(100, 8, "", 30);
    for (const [cols, rows] of [
      [50, 8],
      [100, 8],
      [40, 5],
      [100, 12],
    ]) {
      resize(cols, rows);
      expect(text()).toBe(`${lines(30)}\n${PROMPT}${TYPED}`);
    }
    model.dispose();
  });

  // Moving a pane remounts it, and it passes through sizes in between within a frame or two.
  it.each([
    ["narrower twice", 100, [70, 50]],
    ["narrower, then back", 100, [50, 100]],
    ["wider twice", 40, [60, 100]],
    ["narrower three times", 160, [120, 80, 30]],
  ])("%s before the shell has answered", (_, from, sizes) => {
    const { model, write, text } = shell(from, 12);
    let told = from;
    const answers: string[] = [];
    let wanted = from;
    const fit = () => {
      if (wanted === model.cols || model.deferResize(fit)) return;
      model.resize(wanted, 12);
      const up = Math.floor((PROMPT.length + TYPED.length - 1) / told);
      told = wanted;
      answers.push(
        `${"\x1b[A".repeat(up)}\r\r\x1b[J\x1b]133;A\x07${PROMPT}\x1b]133;B\x07${TYPED}`,
      );
    };
    for (const cols of sizes) {
      wanted = cols;
      fit();
    }
    while (answers.length > 0) write(answers.shift() ?? "");
    expect(model.cols).toBe(sizes[sizes.length - 1]);
    expect(text()).toBe(`${lines(3)}\n${PROMPT}${TYPED}`);
    model.dispose();
  });

  it("stops waiting for a shell that never redraws", () => {
    vi.useFakeTimers();
    const { model } = shell(100, 12);
    model.resize(70, 12);
    const next = vi.fn();
    expect(model.deferResize(next)).toBe(true);
    vi.advanceTimersByTime(RESIZE_REDRAW_WAIT_MS);
    expect(next).toHaveBeenCalledTimes(1);
    expect(model.deferResize(next)).toBe(false);
    model.dispose();
    vi.useRealTimers();
  });

  it("leaves a running command's output to the reflow", () => {
    const { model, write, text } = shell(100, 10);
    write("\r\n\x1b]133;C\x07");
    write("x".repeat(80));
    model.resize(50, 10);
    expect(text()).toContain("x".repeat(80));
    expect(text()).toContain(TYPED);
    model.dispose();
  });
});
