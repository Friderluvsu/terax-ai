import { invoke } from "@tauri-apps/api/core";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { FIRST_RESTORED_ID, type Tab } from "@/modules/tabs/lib/useTabs";
import { readTerminalGpuTheme } from "@/modules/terminal/ghostty/gpu/terminalVisuals";
import { ghosttyGridForLeaf } from "@/modules/terminal/ghostty/useGhosttyTerminalSession";
import { leafIds, type PaneNode } from "@/modules/terminal/lib/panes";
import { hydrateTabs, isSerializableTab, serializeTabs } from "./serialize";
import type { SpaceMeta } from "./store";
import { useSpaces } from "./useSpaces";

export type StartupShell = {
  /** The pane id the next launch will give this terminal. */
  paneId: number;
  /** The pane that shows it now. */
  liveId: number;
  cwd: string | null;
  blocks: boolean;
};

function leaves(node: PaneNode): { id: number; cwd?: string }[] {
  return node.kind === "leaf" ? [node] : node.children.flatMap(leaves);
}

/**
 * The shells the next launch opens first: the terminals of the active tab, as restoring
 * the saved tabs will number them. Local terminals only; an ssh or WSL one waits for its host.
 */
export function startupShells(
  spaces: SpaceMeta[],
  activeSpaceId: string,
  tabs: Tab[],
  activeId: number,
): StartupShell[] {
  const live = tabs.find((tab) => tab.id === activeId);
  if (live?.kind !== "terminal" || !isSerializableTab(live)) return [];
  const space = spaces.find(({ id }) => id === activeSpaceId);
  if (space?.env.kind !== "local" || live.spaceId !== activeSpaceId) return [];

  let next = FIRST_RESTORED_ID;
  const allocId = () => next++;
  for (const { id } of spaces) {
    const group = tabs.filter((tab) => tab.spaceId === id);
    const restored = hydrateTabs(serializeTabs(group), id, allocId);
    if (id !== activeSpaceId) continue;
    const tab = restored[group.filter(isSerializableTab).indexOf(live)];
    if (tab?.kind !== "terminal") return [];
    const liveIds = leafIds(live.paneTree);
    return leaves(tab.paneTree).map((leaf, index) => ({
      paneId: leaf.id,
      liveId: liveIds[index],
      cwd: leaf.cwd ?? null,
      blocks: !!tab.blocks,
    }));
  }
  return [];
}

let remembered = "";

/** Tells native which shells to start at the next launch, before the page has loaded. */
export function rememberStartupShells(
  activeSpaceId: string,
  tabs: Tab[],
  activeId: number,
): void {
  const { foreground, background, cursor, palette } = readTerminalGpuTheme();
  const shell = usePreferencesStore.getState().terminalShell || null;
  const shells = startupShells(
    useSpaces.getState().spaces,
    activeSpaceId,
    tabs,
    activeId,
  ).flatMap(({ liveId, ...request }) => {
    const grid = ghosttyGridForLeaf(liveId);
    return grid
      ? [
          {
            ...request,
            ...grid,
            shell,
            colors: { foreground, background, cursor, palette },
          },
        ]
      : [];
  });
  const json = JSON.stringify(shells);
  if (json === remembered) return;
  remembered = json;
  void invoke("pty_remember", { shells }).catch(() => {
    remembered = "";
  });
}
