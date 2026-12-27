import { invoke } from "@tauri-apps/api/core";
import { initLaunchDir } from "@/lib/launchDir";
import { initWorkspaceDirs } from "@/lib/workspaceDirs";
import { usePreferencesStore } from "@/modules/settings/preferences";
import type { LoadedSpaces } from "@/modules/spaces/lib/store";
import { preloadSpaces } from "@/modules/spaces/lib/useSpacesBoot";
import { preloadTerminal } from "@/modules/terminal/ghostty/preloadTerminal";

/** Whether the window opens on a terminal; a first launch does too. */
export function opensOnTerminal({
  spaces,
  activeId,
  states,
}: LoadedSpaces): boolean {
  const active = spaces.find((space) => space.id === activeId) ?? spaces[0];
  const state = active && states.get(active.id);
  if (!state?.tabs?.length) return true;
  const tab = state.tabs[state.activeTabIndex] ?? state.tabs[0];
  return tab.kind === "terminal";
}

/** What the first render needs. The terminal's own parts keep loading behind it. */
export async function prepareStartup(): Promise<void> {
  const spaces = preloadSpaces();
  await Promise.all([
    // Reap PTY sessions orphaned by a prior webview load before any tab spawns.
    invoke("pty_close_all").catch(() => {}),
    // Seed before first paint so default tab mounts at target cwd (no flicker).
    initLaunchDir(),
    initWorkspaceDirs(),
    // Rendered once with the saved theme, zoom and fonts instead of twice.
    usePreferencesStore
      .getState()
      .init()
      .catch(() => {}),
  ]);
  // A read that fails is met again, and reported, by the boot that restores the tabs.
  await spaces.then(
    async (loaded) => {
      if (opensOnTerminal(loaded)) await preloadTerminal();
    },
    () => {},
  );
}
