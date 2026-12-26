export const LEGACY_MOBILE_CONFIG_KEY = "terax:mobile-config";

const LEGACY_RELAY_PORT = 8770;
const OWNER_ID = /^\d{1,15}$/;

/** Older fork builds kept phone access in one localStorage object. Returns it as
 *  settings store entries, or none when there is nothing usable to carry over. */
export function legacyMobileEntries(raw: string | null): [string, unknown][] {
  if (!raw) return [];
  let old: Record<string, unknown> | null;
  try {
    old = JSON.parse(raw);
  } catch {
    return [];
  }
  if (typeof old !== "object" || old === null || Array.isArray(old)) return [];

  const text = (value: unknown) =>
    typeof value === "string" ? value.trim() : "";
  const relay = old.mode === "relay";
  const owner = text(old.telegramOwnerId);
  return [
    ["mobileRelayHost", text(old.relayHost)],
    [
      "mobileRelayRemotePort",
      Number.isInteger(old.relayPort) ? old.relayPort : LEGACY_RELAY_PORT,
    ],
    ["mobileRelayPublicUrl", text(old.publicUrl)],
    ["mobileTelegramOwnerId", OWNER_ID.test(owner) ? owner : ""],
    // An owner id on a relay was all the old build needed to allow sign-in.
    ["mobileTelegramSignIn", relay && OWNER_ID.test(owner)],
    ["mobileAlertsTelegram", old.telegramAlerts !== false],
    // Last: its presence marks the move as done, so a failed write is retried.
    ["mobileTransport", relay ? "relay" : "cloudflare"],
  ];
}
