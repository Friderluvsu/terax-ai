import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { continueMotion, inputMotionChanges } from "./inputMotion";

function edit(doc: string, from: number, to: number, insert: string) {
  const state = EditorState.create({ doc });
  const set = inputMotionChanges(
    state.update({ changes: { from, to, insert } }),
    0,
  );
  const found: { from: number; to: number; name: string }[] = [];
  if (set)
    for (const cursor = set.iter(); cursor.value; cursor.next())
      found.push({
        from: cursor.from,
        to: cursor.to,
        name: cursor.value.spec.class ?? "sink",
      });
  return found;
}

describe("inputMotionChanges", () => {
  it("marks each typed character but not the blanks", () => {
    expect(edit("ls", 2, 2, " -l")).toEqual([
      { from: 3, to: 4, name: "cm-rise" },
      { from: 4, to: 5, name: "cm-rise" },
    ]);
  });

  it("marks a long paste as one piece", () => {
    expect(edit("", 0, 0, "x".repeat(500))).toEqual([
      { from: 0, to: 500, name: "cm-appear" },
    ]);
  });

  it("lets erased text sink where it was, and nothing for a line break", () => {
    expect(edit("git", 2, 3, "")).toEqual([{ from: 2, to: 2, name: "sink" }]);
    expect(edit("a\nb", 1, 3, "")).toEqual([]);
  });

  it("does not split a surrogate pair", () => {
    expect(edit("", 0, 0, "😀")).toEqual([{ from: 0, to: 2, name: "cm-rise" }]);
  });

  it("continues a character where it was when the next one is typed", () => {
    const empty = EditorState.create({ doc: "" });
    const first = empty.update({ changes: { from: 0, insert: "a" } });
    const set = inputMotionChanges(first, 1000);
    if (!set) throw new Error("expected decorations");
    const second = first.state.update({ changes: { from: 1, insert: "b" } });
    const [kept] = continueMotion(set, second, 1060);
    expect(kept.value.spec.attributes.style).toBe("animation-delay:-60ms");
    expect(continueMotion(set, second, 1200)).toEqual([]);
  });
});
