import { describe, expect, it } from "vitest";
import { fadeIn, fadeOut, treeChange } from "./treeMotion";

describe("treeChange", () => {
  it("finds the rows a folder opened or closed", () => {
    const closed = ["a", "b", "c"];
    const open = ["a", "a/1", "a/2", "b", "c"];
    expect(treeChange(closed, open)).toEqual({ at: 1, added: 2, removed: 0 });
    expect(treeChange(open, closed)).toEqual({ at: 1, added: 0, removed: 2 });
  });

  it("takes files replacing the loading row as opening", () => {
    expect(
      treeChange(["a", "loading:a", "b"], ["a", "a/1", "a/2", "b"]),
    ).toEqual({ at: 1, added: 2, removed: 1 });
  });

  it("leaves everything else alone", () => {
    expect(treeChange(["a", "b"], ["a", "b"])).toBeNull();
    expect(treeChange(["a", "b"], ["a", "rename:b"])).toBeNull();
    expect(treeChange(["a", "b"], ["x", "y", "z"])).toBeNull();
    expect(treeChange([], ["a"])).toBeNull();
  });
});

describe("fades", () => {
  it("stay inside the motion and follow the moving edge", () => {
    for (const count of [1, 2, 7, 60]) {
      let lastIn = 0;
      let lastOut = 1;
      for (let index = 0; index < count; index++) {
        const [inStart, inEnd] = fadeIn(index, count);
        const [outStart, outEnd] = fadeOut(index, count);
        for (const at of [inStart, inEnd, outStart, outEnd]) {
          expect(at).toBeGreaterThanOrEqual(0);
          expect(at).toBeLessThanOrEqual(1);
        }
        expect(inStart).toBeLessThan(inEnd);
        expect(outStart).toBeLessThan(outEnd);
        expect(inStart).toBeGreaterThanOrEqual(lastIn);
        expect(outEnd).toBeLessThanOrEqual(lastOut);
        lastIn = inStart;
        lastOut = outEnd;
      }
    }
  });
});
