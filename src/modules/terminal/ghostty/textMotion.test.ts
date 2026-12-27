import { afterEach, beforeEach, expect, it, vi } from "vitest";

class FakeElement {
  children: FakeElement[] = [];
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  textContent = "";
  parent: FakeElement | null = null;
  setAttribute() {}
  pressKey = () => {};
  addEventListener(_type: string, listener: () => void) {
    this.pressKey = listener;
  }
  getContext() {
    return null;
  }
  animate() {
    return {};
  }
  append(...nodes: FakeElement[]) {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }
  prepend(node: FakeElement) {
    this.append(node);
  }
  replaceChildren(...nodes: FakeElement[]) {
    this.children = [];
    this.append(...nodes);
  }
  remove() {
    if (this.parent)
      this.parent.children = this.parent.children.filter((c) => c !== this);
  }
  /** Colors of the letters shown, in order. */
  colors(): string[] {
    return [
      ...(this.style.color ? [this.style.color] : []),
      ...this.children.flatMap((child) => child.colors()),
    ];
  }
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("document", {
    createElement: () => new FakeElement(),
    createDocumentFragment: () => new FakeElement(),
  });
});

afterEach(() => vi.unstubAllGlobals());

const WHITE = 0xffffff;
const RED = 0xe35d5d;

async function screen() {
  const { textMotionCells } = await import("./textMotion");
  const { usePreferencesStore } = await import(
    "@/modules/settings/preferences"
  );
  usePreferencesStore.setState({ terminalTextAnimation: true });
  const root = new FakeElement();
  let revision = 0;
  const show = (text: string, color: number, flags = 0) =>
    textMotionCells(
      {
        root: root as unknown as HTMLElement,
        cell: { width: 8, height: 16 },
        shiftY: 0,
        font: {
          family: "m",
          size: 14,
          weight: "400",
          lineHeight: 1,
          letterSpacing: 0,
        },
        scrolled: () => false,
        cursor: () => ({ x: text.length, y: 0 }),
      },
      () =>
        ({
          length: 20,
          flags: () => flags,
          width: () => 1,
          codepoint: (cell: number) => text.codePointAt(cell) ?? 0,
          foregroundPacked: () => color,
          backgroundPacked: () => 0,
        }) as never,
      20,
      1,
      ++revision,
    );
  return { root, show };
}

it("recolors text that a shell highlights right after printing it", async () => {
  const { root, show } = await screen();
  show("$", WHITE);
  root.pressKey();
  show("$ command", WHITE);
  expect(root.colors()).toContain("rgb(255 255 255 / 1)");
  show("$ command", RED, 1);
  expect(root.colors().length).toBeGreaterThan(0);
  expect(new Set(root.colors())).toEqual(new Set(["rgb(227 93 93 / 1)"]));
});

it("drops a copy whose letters changed", async () => {
  const { root, show } = await screen();
  show("$", WHITE);
  root.pressKey();
  show("$ command", WHITE);
  show("$ another", RED);
  expect(root.colors()).not.toContain("rgb(255 255 255 / 1)");
});
