import { displayAgent, useAgentStore } from "@/modules/agents";
import { useSpaces } from "@/modules/spaces";
import type { Tab } from "@/modules/tabs/lib/useTabs";
import {
  getLeafBlockMode,
  leafScreen,
  pasteIntoSession,
  submitToLeaf,
  writeToSession,
} from "@/modules/terminal/lib/terminalSessionApi";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { type RefObject, useEffect } from "react";
import {
  describeTerminals,
  keySequence,
  MobileRequestError,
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
};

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
      return { terminals };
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

export function useMobileBridge({
  tabsRef,
  activeTabIdRef,
  warmTab,
}: Options): void {
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<MobileRequest>("terax:mobile-request", ({ payload }) => {
      let reply: { ok: boolean; result?: unknown; error?: string };
      try {
        reply = {
          ok: true,
          result: handle(payload, { tabsRef, activeTabIdRef, warmTab }),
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
  }, [tabsRef, activeTabIdRef, warmTab]);
}
