import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { legacyMobileEntries } from "./legacyMobilePrefs";

const state = vi.hoisted(() => ({
  entries: [] as [string, unknown][],
  written: new Map<string, unknown>(),
  failOn: null as string | null,
}));

vi.mock("@tauri-apps/plugin-store", () => ({
  LazyStore: class {
    entries = async () => state.entries;
    get = async () => undefined;
    set = async (key: string, value: unknown) => {
      if (key === state.failOn) throw new Error("disk full");
      state.written.set(key, value);
    };
    save = async () => undefined;
  },
  Store: class {},
}));
vi.mock("@tauri-apps/api/event", () => ({
  emit: async () => undefined,
  listen: async () => () => undefined,
}));

const LEGACY = JSON.stringify({
  mode: "relay",
  relayHost: "oracle",
  relayPort: 8770,
  publicUrl: "https://term.example.com",
  telegramOwnerId: "123456789",
  telegramAlerts: false,
});
const MIGRATED = {
  mobileTransport: "relay",
  mobileRelayHost: "oracle",
  mobileRelayRemotePort: 8770,
  mobileRelayPublicUrl: "https://term.example.com",
  mobileTelegramOwnerId: "123456789",
  mobileTelegramSignIn: true,
  mobileAlertsTelegram: false,
};

async function load(stored: [string, unknown][], legacy: string | null) {
  state.entries = stored;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key === "terax:mobile-config" ? legacy : null),
  });
  vi.resetModules();
  return (await import("./store")).loadPreferences();
}

describe("phone settings of older fork builds", () => {
  beforeEach(() => {
    state.written.clear();
    state.failOn = null;
  });
  afterEach(() => vi.unstubAllGlobals());

  it("move into the settings store on first load", async () => {
    expect(await load([], LEGACY)).toMatchObject(MIGRATED);
    expect(Object.fromEntries(state.written)).toEqual(MIGRATED);
  });

  it("never replace a choice made in the new settings", async () => {
    const prefs = await load([["mobileTransport", "cloudflare"]], LEGACY);
    expect(prefs.mobileTransport).toBe("cloudflare");
    expect(prefs.mobileRelayHost).toBe("");
    expect(state.written.size).toBe(0);

    const partial = await load([["mobileRelayHost", "new-host"]], LEGACY);
    expect(partial.mobileRelayHost).toBe("new-host");
    expect(state.written.has("mobileRelayHost")).toBe(false);
  });

  it("leave a failed move unmarked so the next start retries it", async () => {
    state.failOn = "mobileRelayPublicUrl";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await load([], LEGACY)).toMatchObject(MIGRATED);
    expect(state.written.has("mobileTransport")).toBe(false);
    warn.mockRestore();
  });

  it("keep sign-in off without a relay and an owner", () => {
    const signIn = (config: object) =>
      new Map(legacyMobileEntries(JSON.stringify(config))).get(
        "mobileTelegramSignIn",
      );
    expect(signIn({ mode: "quick", telegramOwnerId: "1" })).toBe(false);
    expect(signIn({ mode: "relay", telegramOwnerId: "@me" })).toBe(false);
  });

  it("ignore a missing or broken entry", () => {
    for (const raw of [null, "", "{", "null", "[]", "7"]) {
      expect(legacyMobileEntries(raw)).toEqual([]);
    }
  });

  it("carry Option as Meta over to its new name", async () => {
    const old: [string, unknown] = ["terminalOptionAsMeta", "left"];
    expect((await load([old], null)).terminalMacOptionAsAlt).toBe("left");
    expect(
      (await load([old, ["terminalMacOptionAsAlt", "off"]], null))
        .terminalMacOptionAsAlt,
    ).toBe("off");
  });
});
