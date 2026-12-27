import { type RefObject, useCallback, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { homeDir } from "@tauri-apps/api/path";
import { workspaceDirs } from "@/lib/workspaceDirs";
import { native } from "@/modules/ai/lib/native";
import { hasUnsavedEditorContent, type Tab } from "@/modules/tabs";
import {
  assertNever,
  getWslHome,
  LOCAL_WORKSPACE,
  sameWorkspaceEnv,
  type WorkspaceEnv,
} from "@/modules/workspace";

async function resolveEnvHome(env: WorkspaceEnv): Promise<string> {
  switch (env.kind) {
    case "local":
      return workspaceDirs().home ?? (await homeDir()).replace(/\\/g, "/");
    case "wsl":
      return getWslHome(env.distro);
    case "ssh":
      return invoke<string>("ssh_home", { host: env.host });
    default:
      return assertNever(env);
  }
}

type Params = {
  tabsRef: RefObject<Tab[]>;
  workspaceEnv: WorkspaceEnv;
  setWorkspaceEnv: (env: WorkspaceEnv) => void;
  resetWorkspace: (home?: string) => void;
  /** Dispose live sessions and clear App-owned pane/handle ref maps. */
  clearWorkspaceState: () => void;
};

/**
 * Owns the resolved home / launch cwd. switchWorkspace runs an interactive
 * local⇄WSL switch (tears down sessions, re-authorizes home, resets tabs);
 * adoptWorkspaceEnv applies a space's env + home on restore, without teardown.
 */
export function useWorkspaceSwitcher({
  tabsRef,
  workspaceEnv,
  setWorkspaceEnv,
  resetWorkspace,
  clearWorkspaceState,
}: Params) {
  const [home, setHome] = useState(() => workspaceDirs().home);
  const [launchCwd, setLaunchCwd] = useState(() => workspaceDirs().cwd);

  const authorizeHome = useCallback(async (nextHome: string) => {
    setHome(nextHome);
    setLaunchCwd(nextHome);
    try {
      await native.workspaceAuthorize(nextHome);
    } catch {
      // Non-fatal — git panel will surface "not authorized" if needed.
    }
  }, []);

  const switchWorkspace = useCallback(
    async (env: WorkspaceEnv): Promise<boolean> => {
      if (sameWorkspaceEnv(env, workspaceEnv)) return false;
      const dirty = tabsRef.current.some(hasUnsavedEditorContent);
      if (dirty) {
        window.alert(
          "Save or close unsaved editor tabs before switching workspace.",
        );
        return false;
      }

      let nextHome: string;
      try {
        nextHome = await resolveEnvHome(env);
      } catch (e) {
        window.alert(String(e));
        return false;
      }

      clearWorkspaceState();
      setWorkspaceEnv(env.kind === "local" ? LOCAL_WORKSPACE : env);
      await authorizeHome(nextHome);
      resetWorkspace(nextHome);
      return true;
    },
    [
      workspaceEnv,
      setWorkspaceEnv,
      resetWorkspace,
      tabsRef,
      clearWorkspaceState,
      authorizeHome,
    ],
  );

  const adoptWorkspaceEnv = useCallback(
    async (env: WorkspaceEnv): Promise<string | null> => {
      setWorkspaceEnv(env.kind === "local" ? LOCAL_WORKSPACE : env);
      let nextHome: string;
      try {
        nextHome = await resolveEnvHome(env);
      } catch {
        if (env.kind === "ssh") {
          setHome(null);
          setLaunchCwd(null);
        }
        return null;
      }
      // Rust authorizes the local home at startup, so restoring a local space
      // does not wait for it again.
      const authorized = authorizeHome(nextHome);
      if (env.kind !== "local") await authorized;
      return nextHome;
    },
    [setWorkspaceEnv, authorizeHome],
  );

  return {
    home,
    launchCwd,
    switchWorkspace,
    adoptWorkspaceEnv,
  };
}
