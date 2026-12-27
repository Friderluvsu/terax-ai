import { describe, expect, it, vi } from "vitest";
import type { WorkspaceEnv } from "@/modules/workspace";
import { FIRST_RESTORED_ID, type Tab } from "@/modules/tabs/lib/useTabs";
import { hydrateTabs, type SerializedTab, serializeTabs } from "./serialize";
import { startupShells } from "./startupShells";

vi.mock("@/modules/terminal/ghostty/useGhosttyTerminalSession", () => ({
  ghosttyGridForLeaf: () => null,
}));

const space = (id: string, env: WorkspaceEnv = { kind: "local" }) => ({
  id,
  name: id,
  root: null,
  env,
  createdAt: 0,
  updatedAt: 0,
});

const leaf = (cwd: string, active?: boolean) => ({
  kind: "leaf" as const,
  cwd,
  ...(active && { active }),
});

const saved: Record<string, SerializedTab[]> = {
  a: [
    { kind: "editor", path: "/x/readme.md" },
    { kind: "terminal", tree: leaf("/a") },
  ],
  b: [
    { kind: "terminal", tree: leaf("/b0") },
    {
      kind: "terminal",
      blocks: true,
      tree: {
        kind: "split",
        dir: "row",
        children: [
          leaf("/b1"),
          {
            kind: "split",
            dir: "col",
            children: [leaf("/b2", true), leaf("/b3")],
          },
        ],
      },
    },
  ],
};

function restore(start: number, tabs = saved): Tab[] {
  let next = start;
  return ["a", "b"].flatMap((id) => hydrateTabs(tabs[id], id, () => next++));
}

describe("startupShells", () => {
  it("numbers the active tab's panes as the next restore does", () => {
    // Live ids are those of a long session, not of a fresh restore.
    const live = restore(500);
    const active = live[live.length - 1];
    const shells = startupShells(
      [space("a"), space("b")],
      "b",
      live,
      active.id,
    );
    const next = restore(FIRST_RESTORED_ID, {
      a: serializeTabs(live.filter((tab) => tab.spaceId === "a")),
      b: serializeTabs(live.filter((tab) => tab.spaceId === "b")),
    });
    const tab = next[next.length - 1];
    if (tab.kind !== "terminal" || tab.paneTree.kind !== "split")
      throw new Error("expected the split tab");
    const [first, nested] = tab.paneTree.children;
    if (nested.kind !== "split") throw new Error("expected the nested split");
    expect(
      shells.map(({ paneId, cwd, blocks }) => ({ paneId, cwd, blocks })),
    ).toEqual(
      [first, ...nested.children].map((node) => ({
        paneId: node.id,
        cwd: node.kind === "leaf" ? node.cwd : null,
        blocks: true,
      })),
    );
    expect(shells.every(({ liveId }) => liveId >= 500)).toBe(true);
  });

  it("starts nothing for an editor, a remote space or a private terminal", () => {
    const live = restore(500);
    const spaces = [space("a"), space("b")];
    expect(startupShells(spaces, "a", live, live[0].id)).toEqual([]);
    const remote = [space("a"), space("b", { kind: "ssh", host: "h" })];
    expect(startupShells(remote, "b", live, live[2].id)).toEqual([]);
    const hidden = live.map((tab) =>
      tab.kind === "terminal" ? { ...tab, private: true } : tab,
    );
    expect(startupShells(spaces, "b", hidden, live[2].id)).toEqual([]);
  });
});
