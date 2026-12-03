import {
  AGENT_LAUNCHERS,
  type AgentLauncherId,
  displayAgent,
  findAgentLauncher,
  useAgentStore,
  validateAgentLaunchCommand,
} from "@/modules/agents";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { useSpaces } from "@/modules/spaces";
import type { Tab } from "@/modules/tabs/lib/useTabs";
import {
  getLeafBlockMode,
  leafCwd,
  leafScreen,
  pasteIntoSession,
  submitToLeaf,
  whenSessionReady,
  writeToSession,
} from "@/modules/terminal/lib/terminalSessionApi";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { type RefObject, useEffect, useRef } from "react";
import {
  describeTerminals,
  keySequence,
  MobileRequestError,
  parseNew,
  parseScreen,
  parseSend,
  requireTerminal,
  screenHash,
} from "./lib/protocol";
import { detectChoices, reflowForPhone } from "./lib/phoneView";

// Agent TUIs treat a burst of input as a paste, so an Enter in the same write lands as a newline instead of submitting.
const SUBMIT_DELAY_MS = 120;

type MobileRequest = { id: number; method: string; params: unknown };

type Options = {
  tabsRef: RefObject<Tab[]>;
  activeTabIdRef: RefObject<number>;
  warmTab: (tabId: number) => void;
  newTabInSpace: (spaceId: string, cwd?: string) => number;
  newAgentGroupTab: (
    cwd: string | undefined,
    title: string,
    instances: 1,
    options: { spaceId?: string; activate?: boolean },
  ) => { tabId: number; leafIds: number[] };
  closePaneByLeaf: (leafId: number) => void;
};

function launchableAgents(): {
  id: AgentLauncherId;
  label: string;
  command: string;
}[] {
  const stored = usePreferencesStore.getState().agentLaunchCommands;
  return AGENT_LAUNCHERS.flatMap(({ id, label }) => {
    const command = validateAgentLaunchCommand(stored[id]);
    return command.ok ? [{ id, label, command: command.command }] : [];
  });
}

function openTerminal(params: unknown, options: Options): { tab: number } {
  const spaces = useSpaces.getState().spaces;
  const agents = launchableAgents();
  const request = parseNew(
    params,
    spaces.map((space) => space.id),
    agents.map((agent) => agent.id),
  );
  const cwd =
    (request.from !== null ? leafCwd(request.from) : null) ??
    spaces.find((space) => space.id === request.spaceId)?.root ??
    undefined;
  const agent = agents.find((item) => item.id === request.agent);
  if (!agent) {
    const tab = options.newTabInSpace(request.spaceId, cwd);
    options.warmTab(tab);
    return { tab };
  }
  const { tabId, leafIds } = options.newAgentGroupTab(cwd, agent.label, 1, {
    spaceId: request.spaceId,
    activate: false,
  });
  const leaf = leafIds[0];
  const hooksReady = findAgentLauncher(agent.id).supportsHooks
    ? invoke("agent_enable_hooks", { agent: agent.id }).catch(() => {})
    : Promise.resolve();
  void Promise.all([whenSessionReady(leaf), hooksReady]).then(() =>
    writeToSession(leaf, `${agent.command}\r`),
  );
  return { tab: tabId };
}

function sendText(leaf: number, text: string, enter: boolean): boolean {
  if (enter && getLeafBlockMode(leaf) === "prompt") {
    submitToLeaf(leaf, text);
    return true;
  }
  if (text === "") return enter ? writeToSession(leaf, "\r") : true;
  const written = text.includes("\n")
    ? pasteIntoSession(leaf, text)
    : writeToSession(leaf, text);
  if (written && enter) {
    setTimeout(() => writeToSession(leaf, "\r"), SUBMIT_DELAY_MS);
  }
  return written;
}

function handle(request: MobileRequest, options: Options): unknown {
  const terminals = describeTerminals(
    options.tabsRef.current ?? [],
    options.activeTabIdRef.current ?? 0,
    useAgentStore.getState().sessions,
    displayAgent,
    useSpaces.getState().spaces,
  );
  switch (request.method) {
    case "list":
      return {
        terminals,
        spaces: useSpaces
          .getState()
          .spaces.map((space) => ({ id: space.id, name: space.name })),
        agents: launchableAgents().map(({ id, label }) => ({ id, label })),
      };
    case "new":
      return openTerminal(request.params, options);
    case "close": {
      const { leaf } = requireTerminal(request.params, terminals);
      options.closePaneByLeaf(leaf);
      return { ok: true };
    }
    case "screen": {
      const terminal = requireTerminal(request.params, terminals);
      const { lines, since, wrap } = parseScreen(request.params);
      if (terminal.cold) options.warmTab(terminal.tab);
      const screen = terminal.cold ? null : leafScreen(terminal.leaf, lines);
      if (!screen) return { starting: true };
      const text = wrap ? reflowForPhone(screen.text) : screen.text;
      const hash = screenHash(text, screen.cols);
      if (hash === since) return { unchanged: true, hash };
      const choices = detectChoices(screen.text);
      return { text, cols: screen.cols, hash, choices };
    }
    case "send": {
      const { leaf } = requireTerminal(request.params, terminals);
      const { text, enter } = parseSend(request.params);
      if (!sendText(leaf, text, enter)) {
        throw new MobileRequestError("terminal is not accepting input");
      }
      return { ok: true };
    }
    case "key": {
      const { leaf } = requireTerminal(request.params, terminals);
      if (!writeToSession(leaf, keySequence(request.params))) {
        throw new MobileRequestError("terminal is not accepting input");
      }
      return { ok: true };
    }
    default:
      throw new MobileRequestError("unknown method");
  }
}

export function useMobileBridge(options: Options): void {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<MobileRequest>("terax:mobile-request", ({ payload }) => {
      let reply: { ok: boolean; result?: unknown; error?: string };
      try {
        reply = {
          ok: true,
          result: handle(payload, optionsRef.current),
        };
      } catch (error) {
        reply = {
          ok: false,
          error:
            error instanceof MobileRequestError
              ? error.message
              : "request failed",
        };
        if (!(error instanceof MobileRequestError)) {
          console.error("[terax] phone request failed:", error);
        }
      }
      void invoke("mobile_respond", { requestId: payload.id, reply });
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
}
