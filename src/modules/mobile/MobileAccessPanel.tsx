import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import { MobileAccessSettings } from "./MobileAccessSettings";
import {
  describeTarget,
  loadConfig,
  type MobileConfig,
  relayErrors,
  saveConfig,
  startOptions,
} from "./lib/config";
import { type MobileStatus, phoneConnected } from "./lib/status";

const INSTALL_COMMAND = "brew install cloudflared";

type Props = {
  status: MobileStatus;
  onStatus: (status: MobileStatus) => void;
};

function useCopy(): [string | null, (key: string, text: string) => void] {
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return [
    copied,
    (key, text) => {
      void navigator.clipboard.writeText(text).then(() => setCopied(key));
    },
  ];
}

export default function MobileAccessPanel({ status, onStatus }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [copied, copy] = useCopy();
  const [config, setConfig] = useState<MobileConfig>(loadConfig);
  const [editing, setEditing] = useState(
    () => config.mode === "relay" && relayErrors(config) !== null,
  );

  const updateConfig = (next: MobileConfig) => {
    setConfig(next);
    saveConfig(next);
  };

  useEffect(() => {
    if (!status.running) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      void invoke<MobileStatus>("mobile_status").then(onStatus);
    }, 2000);
    return () => clearInterval(timer);
  }, [status.running, onStatus]);

  const qrSrc = useMemo(
    () =>
      status.tunnel.qrSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(status.tunnel.qrSvg)}`
        : null,
    [status.tunnel.qrSvg],
  );

  const run = async (command: "mobile_start" | "mobile_stop") => {
    setBusy(true);
    setError(null);
    try {
      if (command === "mobile_stop") {
        await invoke(command);
      } else {
        const invalid = config.mode === "relay" ? relayErrors(config) : null;
        if (invalid) {
          setError(invalid);
          setEditing(true);
          return;
        }
        setEditing(false);
        onStatus(
          await invoke<MobileStatus>(command, {
            options: startOptions(config),
          }),
        );
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const restart = async () => {
    await run("mobile_stop");
    await run("mobile_start");
  };

  const { tunnel } = status;
  const connected = phoneConnected(status, now);
  const ready = status.running && tunnel.state === "ready";
  const subtitle = !status.running
    ? describeTarget(config)
    : connected
      ? "Phone connected"
      : ready
        ? status.telegram === "ready"
          ? "Open the bot in Telegram or scan"
          : "Scan with your phone camera"
        : (tunnel.detail ??
          (tunnel.state === "starting"
            ? tunnel.kind === "relay"
              ? "Connecting to your server"
              : "Creating tunnel"
            : "Link unavailable"));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2.5">
        <span
          className={cn(
            "size-2 shrink-0 rounded-full",
            !status.running
              ? "bg-muted-foreground/40"
              : ready
                ? "bg-emerald-500"
                : tunnel.state === "starting"
                  ? "bg-amber-500"
                  : "bg-destructive",
          )}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="font-medium text-foreground text-sm">
            Phone access
          </span>
          <span className="truncate text-muted-foreground text-xs">
            {subtitle}
          </span>
        </div>
        {status.running ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void run("mobile_stop")}
          >
            Turn off
          </Button>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={editing}
            onClick={() => setEditing((value) => !value)}
          >
            {editing ? "Done" : "Settings"}
          </Button>
        )}
      </div>

      {!status.running && (
        <>
          {editing && (
            <MobileAccessSettings config={config} onChange={updateConfig} />
          )}
          <Button disabled={busy} onClick={() => void run("mobile_start")}>
            {busy ? <Spinner /> : null}
            Turn on
          </Button>
          <p className="text-muted-foreground text-xs">
            Anyone with the link can type into your terminals. Private tabs stay
            hidden.
          </p>
        </>
      )}

      {status.running && tunnel.state === "starting" && (
        <div className="flex h-44 items-center justify-center">
          <Spinner />
        </div>
      )}

      {ready && qrSrc && tunnel.link && (
        <>
          <div className="mx-auto rounded-xl bg-white p-1.5">
            <img
              src={qrSrc}
              alt="QR code with the phone access link"
              className="size-44"
              draggable={false}
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => copy("link", tunnel.link ?? "")}
            >
              {copied === "link" ? "Copied" : "Copy link"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void restart()}
              title="Revoke this link and create a new one"
            >
              New link
            </Button>
          </div>
          {status.telegram === "no-token" && (
            <p className="text-muted-foreground text-xs">
              Telegram sign-in needs a bot token in Settings.
            </p>
          )}
        </>
      )}

      {status.running && tunnel.state === "missing" && (
        <div className="flex flex-col gap-2 text-xs">
          <p className="text-muted-foreground">
            Install cloudflared, then try again.
          </p>
          <button
            type="button"
            onClick={() => copy("install", INSTALL_COMMAND)}
            className="rounded-lg bg-muted px-2.5 py-2 text-left font-mono text-foreground hover:bg-accent"
          >
            {copied === "install" ? "Copied" : INSTALL_COMMAND}
          </button>
          <Button size="sm" disabled={busy} onClick={() => void restart()}>
            Try again
          </Button>
        </div>
      )}

      {status.running && tunnel.state === "failed" && (
        <div className="flex flex-col gap-2 text-xs">
          <p className="break-words text-destructive">
            {tunnel.error ?? "The tunnel stopped."}
          </p>
          <Button size="sm" disabled={busy} onClick={() => void restart()}>
            Try again
          </Button>
        </div>
      )}

      {error && <p className="text-destructive text-xs">{error}</p>}
    </div>
  );
}
