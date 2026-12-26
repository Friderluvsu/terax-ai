import { describe, expect, it } from "vitest";
import { type Box, planPaneMotion } from "./paneMotion";

const box = (x: number, y: number, width: number, height: number): Box => ({
  x,
  y,
  width,
  height,
});
const panes = (entries: Record<string, Box>) =>
  new Map(Object.entries(entries));

describe("planPaneMotion", () => {
  it("grows the pane that takes over a closed one's space", () => {
    const old = box(0, 0, 100, 100);
    expect(
      planPaneMotion(
        panes({ a: old, b: box(104, 0, 96, 100) }),
        panes({ a: box(0, 0, 200, 100) }),
      ),
    ).toEqual([{ kind: "grow", leaf: "a", from: old }]);
  });

  it("opens a split-off pane from its outer edge and leaves the donor alone", () => {
    const whole = panes({ a: box(0, 0, 200, 100) });
    const left = box(0, 0, 98, 100);
    const right = box(102, 0, 98, 100);
    expect(planPaneMotion(whole, panes({ a: left, b: right }))).toEqual([
      { kind: "open", leaf: "b", edge: "right" },
    ]);
    expect(planPaneMotion(whole, panes({ b: left, a: right }))).toEqual([
      { kind: "open", leaf: "b", edge: "left" },
    ]);
    expect(
      planPaneMotion(
        whole,
        panes({ a: box(0, 0, 200, 48), b: box(0, 52, 200, 48) }),
      ),
    ).toEqual([{ kind: "open", leaf: "b", edge: "bottom" }]);
  });

  it("shrinks a zoomed pane back to its place", () => {
    const whole = box(0, 0, 200, 100);
    expect(
      planPaneMotion(
        panes({ a: whole }),
        panes({ a: box(0, 0, 98, 100), b: box(102, 0, 98, 100) }),
        true,
      ),
    ).toEqual([{ kind: "shrink", leaf: "a", from: whole }]);
  });

  it("does nothing for an unchanged, moved or subpixel-different pane", () => {
    const a = box(0, 0, 100, 100);
    expect(planPaneMotion(panes({ a }), panes({ a }))).toEqual([]);
    expect(
      planPaneMotion(panes({ a }), panes({ a: box(0, 0, 100.5, 100) })),
    ).toEqual([]);
    expect(
      planPaneMotion(panes({ a }), panes({ a: box(104, 0, 120, 100) })),
    ).toEqual([]);
  });
});
