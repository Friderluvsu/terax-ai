import { invoke } from "@tauri-apps/api/core";
import { homeDir } from "@tauri-apps/api/path";

export type WorkspaceDirs = { home: string | null; cwd: string | null };

let known: WorkspaceDirs | null = null;

/** Reads the home and launch directories before the first render, which restores tabs with them. */
export async function initWorkspaceDirs(): Promise<void> {
  const [home, cwd] = await Promise.all([
    homeDir().catch(() => null),
    invoke<string>("workspace_current_dir").catch(() => null),
  ]);
  known = { home: home?.replace(/\\/g, "/") ?? null, cwd };
}

export function workspaceDirs(): WorkspaceDirs {
  return known ?? { home: null, cwd: null };
}
