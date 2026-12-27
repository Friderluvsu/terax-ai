import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { SmartPhone01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { type ComponentType, useEffect, useState } from "react";
import {
  alertWarning,
  MOBILE_OFF,
  MOBILE_STATUS_EVENT,
  type MobileStatus,
  normalizeStatus,
} from "./lib/status";
import { useMobileNativePrefs } from "./useMobileNativePrefs";

type PanelProps = {
  status: MobileStatus;
  onStatus: (status: MobileStatus) => void;
};

export function MobileAccessButton() {
  const [open, setOpen] = useState(false);
  const [Panel, setPanel] = useState<ComponentType<PanelProps> | null>(null);
  const [status, setStatus] = useState<MobileStatus>(MOBILE_OFF);
  useMobileNativePrefs();

  useEffect(() => {
    let disposed = false;
    let heard = false;
    let unlisten: (() => void) | undefined;
    void listen<unknown>(MOBILE_STATUS_EVENT, ({ payload }) => {
      heard = true;
      setStatus(normalizeStatus(payload));
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    // After a reload the server and tunnel may still run; no event says so.
    void invoke<unknown>("mobile_status")
      .then((current) => {
        if (!disposed && !heard) setStatus(normalizeStatus(current));
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // The panel loads on first use, before it opens: opening first would show an empty box.
  const changeOpen = async (next: boolean) => {
    if (next && !Panel) {
      const module = await import("./MobileAccessPanel").catch((error) => {
        console.error("[terax] phone panel failed to load:", error);
        return null;
      });
      if (!module) return;
      setPanel(() => module.default);
    }
    setOpen(next);
  };

  const live = status.running && status.tunnel.state === "ready";
  const warning = alertWarning(status);
  const label = warning ?? (live ? "Phone access is on" : "Phone access");

  return (
    <Popover open={open} onOpenChange={(next) => void changeOpen(next)}>
      <PopoverTrigger asChild>
        <Button
          size="icon"
          variant="ghost"
          title={label}
          aria-label={label}
          className={cn(
            "relative size-7 shrink-0 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground",
            status.running && "text-foreground",
          )}
        >
          <HugeiconsIcon icon={SmartPhone01Icon} size={16} strokeWidth={1.75} />
          {status.running && (
            <span
              className={cn(
                "absolute top-1 right-1 size-1.5 rounded-full",
                live && !warning ? "bg-emerald-500" : "bg-amber-500",
              )}
            />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        // The first control would take focus and open its tooltip by itself.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
        className="max-h-[calc(100vh-4rem)] w-80 gap-3 overflow-y-auto"
      >
        {open && Panel && <Panel status={status} onStatus={setStatus} />}
      </PopoverContent>
    </Popover>
  );
}
