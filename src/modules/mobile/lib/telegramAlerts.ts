import { invoke } from "@tauri-apps/api/core";
import { loadConfig, telegramAlertTarget } from "./config";

let phoneAccessRunning = false;

export function setPhoneAccessRunning(running: boolean): void {
  phoneAccessRunning = running;
}

/** Mirrors an away-from-desk agent alert to Telegram with a button that opens its terminal. */
export function sendTelegramAlert(text: string, leafId: number): void {
  if (!phoneAccessRunning) return;
  const target = telegramAlertTarget(loadConfig());
  if (!target) return;
  void invoke("mobile_telegram_notify", {
    ownerId: target.ownerId,
    publicUrl: target.publicUrl,
    text,
    openLeaf: leafId > 0 ? leafId : null,
  }).catch((error) => {
    console.warn("[terax] telegram alert failed:", error);
  });
}
