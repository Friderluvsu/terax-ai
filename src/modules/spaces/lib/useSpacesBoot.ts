import { native } from "@/modules/ai/lib/native";
import { usePreferencesStore } from "@/modules/settings/preferences";
import type { Tab } from "@/modules/tabs";
import { DEFAULT_SPACE_ID } from "@/modules/tabs/lib/useTabs";
import { isLeaf, type PaneNode } from "@/modules/terminal/lib/panes";
import {
  parseWorkspaceScopeKey,
  type WorkspaceEnv,
  workspaceScopeKey,
} from "@/modules/workspace";
import { useLayoutEffect, useRef } from "react";
import { activeSpaceEnv, freshTabCwd } from "./activeSpace";
import { envForSpace } from "./envForSpace";
import { freshTerminalTab, hydrateTabs } from "./serialize";
import {
  type LoadedSpaces,
  loadAll,
  saveActiveId,
  saveSpacesList,
  type SpaceMeta,
} from "./store";
import { useSpaces } from "./useSpaces";

type Params = {
  launchCwd: string | null;
  home: string | null;
  allocId: () => number;
  replaceTabs: (tabs: Tab[], activeId: number) => void;
  markBooted: () => void;
  setActiveSpaceForNewTabs: (id: string) => void;
  adoptWorkspaceEnv: (env: WorkspaceEnv) => Promise<string | null>;
};

// Local spawns need their cwd authorized first. SSH roots only gate later
// remote mutations, and resolving them may wait on an offline host.
export function splitBootAuthorizations(
  cwds: { cwd: string; env: WorkspaceEnv }[],
): {
  awaited: { cwd: string; env: WorkspaceEnv }[];
  background: { cwd: string; env: WorkspaceEnv }[];
} {
  return {
    awaited: cwds.filter((c) => c.env.kind !== "ssh"),
    background: cwds.filter((c) => c.env.kind === "ssh"),
  };
}

export function uniqueCwds(
  tabs: Tab[],
  envOf: (spaceId: string) => WorkspaceEnv,
): { cwd: string; env: WorkspaceEnv }[] {
  const seen = new Map<string, { cwd: string; env: WorkspaceEnv }>();
  for (const t of tabs) {
    if (t.kind !== "terminal") continue;
    const env = envOf(t.spaceId);
    const walk = (n: PaneNode) => {
      if (isLeaf(n)) {
        if (n.cwd) {
          seen.set(`${workspaceScopeKey(env)}\0${n.cwd}`, { cwd: n.cwd, env });
        }
        return;
      }
      for (const c of n.children) walk(c);
    };
    walk(t.paneTree);
  }
  return [...seen.values()];
}

/** Authorizes the terminals' folders; a shell may only start in an authorized one. */
function authorizeCwds(tabs: Tab[], spaces: SpaceMeta[]): Promise<unknown> {
  const { awaited, background } = splitBootAuthorizations(
    uniqueCwds(tabs, (id) => envForSpace(id, spaces)),
  );
  for (const { cwd, env } of background)
    void native.workspaceAuthorize(cwd, env).catch(() => {});
  return Promise.allSettled(
    awaited.map(({ cwd, env }) => native.workspaceAuthorize(cwd, env)),
  );
}

type SavedSpaces = LoadedSpaces & { authorized: Promise<unknown> };

async function loadSaved(): Promise<SavedSpaces> {
  const loaded = await loadAll();
  const tabs = loaded.spaces.flatMap(({ id }) =>
    hydrateTabs(loaded.states.get(id)?.tabs ?? [], id, () => 0),
  );
  return { ...loaded, authorized: authorizeCwds(tabs, loaded.spaces) };
}

let preloaded: Promise<SavedSpaces> | null = null;

/** Reads the saved tabs and authorizes their folders ahead of the boot that restores them. */
export function preloadSpaces(): Promise<LoadedSpaces> {
  preloaded ??= loadSaved();
  return preloaded;
}

export function useSpacesBoot({
  launchCwd,
  home,
  allocId,
  replaceTabs,
  markBooted,
  setActiveSpaceForNewTabs,
  adoptWorkspaceEnv,
}: Params) {
  const done = useRef(false);

  // Before the first paint: with the saved tabs preloaded, the window opens on them.
  useLayoutEffect(() => {
    if (done.current) return;
    done.current = true;

    void (async () => {
      try {
        const saved = preloaded ?? loadSaved();
        preloaded = null;
        const { spaces, activeId, states, authorized } = await saved;

        if (spaces.length === 0) {
          const root = launchCwd ?? home ?? null;
          // Hydrate prefs before reading the saved workspace env.
          await usePreferencesStore
            .getState()
            .init()
            .catch(() => {});
          const meta: SpaceMeta = {
            id: DEFAULT_SPACE_ID,
            name: "Default",
            root,
            env: parseWorkspaceScopeKey(
              usePreferencesStore.getState().defaultWorkspaceEnv,
            ),
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          await saveSpacesList([meta]);
          await saveActiveId(DEFAULT_SPACE_ID);
          setActiveSpaceForNewTabs(DEFAULT_SPACE_ID);
          useSpaces.getState().hydrate([meta], DEFAULT_SPACE_ID);
          return;
        }

        const restored: Tab[] = [];
        for (const space of spaces) {
          const st = states.get(space.id);
          if (!st) continue;
          restored.push(...hydrateTabs(st.tabs, space.id, allocId));
        }

        const active =
          activeId && spaces.some((s) => s.id === activeId)
            ? activeId
            : spaces[0].id;
        setActiveSpaceForNewTabs(active);

        // Apply the space's env+home before the fresh-tab fallback and spawns
        // below; env is set synchronously so cwd resolution picks WSL vs local.
        const env = activeSpaceEnv(spaces, active);
        const restoredHome = await adoptWorkspaceEnv(env);

        // Active space must never be empty, else its tab list shows nothing.
        if (!restored.some((t) => t.spaceId === active)) {
          const cwd = freshTabCwd(env, restoredHome, launchCwd, home);
          const fresh = freshTerminalTab(active, cwd, allocId);
          restored.push(fresh);
          await authorizeCwds([fresh], spaces);
        }
        await authorized;

        const initialActiveIndex: Record<string, number> = {};
        for (const [id, st] of states)
          initialActiveIndex[id] = st.activeTabIndex;
        useSpaces.getState().hydrate(spaces, active, initialActiveIndex);

        const inActive = restored.filter((t) => t.spaceId === active);
        const idx = states.get(active)?.activeTabIndex ?? 0;
        const activeTab = inActive[idx] ?? inActive[0] ?? restored[0];
        replaceTabs(restored, activeTab.id);
      } catch (e) {
        console.error("[terax] spaces boot failed:", e);
      } finally {
        markBooted();
      }
    })();
  }, [
    launchCwd,
    home,
    allocId,
    replaceTabs,
    markBooted,
    setActiveSpaceForNewTabs,
    adoptWorkspaceEnv,
  ]);
}
