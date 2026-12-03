export type MobileMode = "quick" | "relay";

export type MobileConfig = {
  mode: MobileMode;
  relayHost: string;
  relayPort: number;
  publicUrl: string;
  telegramOwnerId: string;
  telegramAlerts: boolean;
};

export type MobileStartOptions = {
  relay: { host: string; remotePort: number; publicUrl: string } | null;
  telegramOwnerId: number | null;
};

export const DEFAULT_MOBILE_CONFIG: MobileConfig = {
  mode: "quick",
  relayHost: "",
  relayPort: 8770,
  publicUrl: "",
  telegramOwnerId: "",
  telegramAlerts: true,
};

const STORAGE_KEY = "terax:mobile-config";
const HOST = /^[A-Za-z0-9._@-]{1,253}$/;
const OWNER_ID = /^\d{1,15}$/;

export function relayErrors(config: MobileConfig): string | null {
  if (!HOST.test(config.relayHost) || config.relayHost.startsWith("-")) {
    return "Enter an SSH host from ~/.ssh/config, for example oracle";
  }
  if (
    !Number.isInteger(config.relayPort) ||
    config.relayPort < 1024 ||
    config.relayPort > 65535
  ) {
    return "Remote port must be between 1024 and 65535";
  }
  if (!/^https:\/\/[A-Za-z0-9.-]+(:\d+)?\/?$/.test(config.publicUrl)) {
    return "Public URL must look like https://term.example.com";
  }
  if (config.telegramOwnerId !== "" && !OWNER_ID.test(config.telegramOwnerId)) {
    return "Telegram user ID is a number";
  }
  return null;
}

export function startOptions(config: MobileConfig): MobileStartOptions | null {
  if (config.mode !== "relay") return null;
  return {
    relay: {
      host: config.relayHost,
      remotePort: config.relayPort,
      publicUrl: config.publicUrl.replace(/\/$/, ""),
    },
    telegramOwnerId: OWNER_ID.test(config.telegramOwnerId)
      ? Number(config.telegramOwnerId)
      : null,
  };
}

export function parseConfig(raw: string | null): MobileConfig {
  try {
    const value = JSON.parse(raw ?? "{}") as Partial<MobileConfig>;
    return {
      mode: value.mode === "relay" ? "relay" : "quick",
      relayHost:
        typeof value.relayHost === "string" ? value.relayHost.trim() : "",
      relayPort: Number.isInteger(value.relayPort)
        ? (value.relayPort as number)
        : DEFAULT_MOBILE_CONFIG.relayPort,
      publicUrl:
        typeof value.publicUrl === "string" ? value.publicUrl.trim() : "",
      telegramOwnerId:
        typeof value.telegramOwnerId === "string"
          ? value.telegramOwnerId.trim()
          : "",
      telegramAlerts: value.telegramAlerts !== false,
    };
  } catch {
    return DEFAULT_MOBILE_CONFIG;
  }
}

export function loadConfig(): MobileConfig {
  try {
    return parseConfig(localStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_MOBILE_CONFIG;
  }
}

export function saveConfig(config: MobileConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {}
}

/** Where agent alerts go, or null when Telegram alerts are not set up. */
export function telegramAlertTarget(
  config: MobileConfig,
): { ownerId: number; publicUrl: string } | null {
  if (config.mode !== "relay" || !config.telegramAlerts) return null;
  if (!OWNER_ID.test(config.telegramOwnerId) || relayErrors(config)) {
    return null;
  }
  return {
    ownerId: Number(config.telegramOwnerId),
    publicUrl: config.publicUrl.replace(/\/$/, ""),
  };
}

/** One line naming where phone access will be reachable. */
export function describeTarget(config: MobileConfig): string {
  if (config.mode !== "relay") return "Private Cloudflare link";
  if (relayErrors(config)) return "Own domain, not set up yet";
  const host = config.publicUrl.replace(/^https:\/\//, "").replace(/\/$/, "");
  return config.telegramOwnerId ? `${host} · Telegram` : host;
}
