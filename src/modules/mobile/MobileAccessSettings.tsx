import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { MobileConfig } from "./lib/config";

type Props = {
  config: MobileConfig;
  onChange: (config: MobileConfig) => void;
};

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is the child
    <label className="flex flex-col gap-1 text-muted-foreground text-xs">
      {label}
      {children}
    </label>
  );
}

export function MobileAccessSettings({ config, onChange }: Props) {
  const [hasToken, setHasToken] = useState<boolean | null>(null);
  const [token, setToken] = useState("");
  const [tokenError, setTokenError] = useState<string | null>(null);

  useEffect(() => {
    void invoke<boolean>("mobile_telegram_has_token").then(setHasToken);
  }, []);

  const saveToken = async (value: string | null) => {
    setTokenError(null);
    try {
      await invoke("mobile_telegram_set_token", { token: value });
      setHasToken(value !== null);
      setToken("");
    } catch (e) {
      setTokenError(String(e));
    }
  };

  const set = (patch: Partial<MobileConfig>) =>
    onChange({ ...config, ...patch });

  return (
    <div className="flex flex-col gap-2.5">
      <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-0.5 text-xs">
        {(["relay", "quick"] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            aria-pressed={config.mode === mode}
            onClick={() => set({ mode })}
            className={`rounded-md px-2 py-1.5 ${
              config.mode === mode
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {mode === "relay" ? "Own domain" : "Cloudflare link"}
          </button>
        ))}
      </div>

      {config.mode === "relay" && (
        <>
          <div className="grid grid-cols-[1fr_5.5rem] gap-2">
            <Field label="SSH host">
              <Input
                value={config.relayHost}
                placeholder="oracle"
                spellCheck={false}
                onChange={(e) => set({ relayHost: e.target.value.trim() })}
              />
            </Field>
            <Field label="Remote port">
              <Input
                inputMode="numeric"
                value={String(config.relayPort)}
                onChange={(e) =>
                  set({ relayPort: Number(e.target.value.replace(/\D/g, "")) })
                }
              />
            </Field>
          </div>
          <Field label="Public URL">
            <Input
              value={config.publicUrl}
              placeholder="https://term.example.com"
              spellCheck={false}
              onChange={(e) => set({ publicUrl: e.target.value.trim() })}
            />
          </Field>
          <Field label="Telegram user ID">
            <Input
              inputMode="numeric"
              value={config.telegramOwnerId}
              placeholder="Shown when you first open the Mini App"
              onChange={(e) => set({ telegramOwnerId: e.target.value.trim() })}
            />
          </Field>
          {/* biome-ignore lint/a11y/noLabelWithoutControl: the switch is the child */}
          <label className="flex items-center justify-between gap-2 text-foreground text-xs">
            Agent alerts in Telegram
            <Switch
              size="sm"
              checked={config.telegramAlerts}
              onCheckedChange={(telegramAlerts) => set({ telegramAlerts })}
            />
          </label>
          <Field label="Telegram bot token">
            {hasToken ? (
              <div className="flex items-center justify-between gap-2 text-foreground">
                <span>Stored in Keychain</span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void saveToken(null)}
                >
                  Remove
                </Button>
              </div>
            ) : (
              <div className="flex gap-2">
                <Input
                  type="password"
                  value={token}
                  placeholder="From @BotFather"
                  autoComplete="off"
                  onChange={(e) => setToken(e.target.value.trim())}
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={token === ""}
                  onClick={() => void saveToken(token)}
                >
                  Save
                </Button>
              </div>
            )}
          </Field>
          {tokenError && (
            <p className="text-destructive text-xs">{tokenError}</p>
          )}
        </>
      )}
    </div>
  );
}
