import { type ReactNode, useEffect, useState } from "react";
import { LAUNCH_ORDER_LAST, launchOrder } from "@/lib/launchOrder";
import { IS_MAC } from "@/lib/platform";
import { REVEAL_MS } from "@/lib/useLaunchReveal";
import { cn } from "@/lib/utils";

/** Enough rows for a tall window; the pane clips the rest. */
const ROWS = 60;
/** Name lengths in percent, repeated: a list of files, not a pattern. */
const NAMES = [38, 52, 30, 61, 44, 27, 56, 35, 48, 66, 33, 41];

type Props = { launched: boolean };

/**
 * Stands where the window's chrome will be while a launch shows only its terminal. Each
 * piece fades out as the real one enters in its place (`.terax-skeleton-item`).
 */
function Skeleton({
  launched,
  className,
  children,
}: Props & { className: string; children: ReactNode }) {
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!launched) return;
    const timer = setTimeout(() => setGone(true), REVEAL_MS);
    return () => clearTimeout(timer);
  }, [launched]);
  if (gone) return null;
  return (
    <div
      aria-hidden="true"
      className={cn("terax-skeleton pointer-events-none absolute", className)}
    >
      {children}
    </div>
  );
}

function Bar({ className, width }: { className?: string; width?: string }) {
  return (
    <span
      className={cn("shrink-0 rounded-md bg-foreground/[0.07]", className)}
      style={width ? { width } : undefined}
    />
  );
}

export function HeaderSkeleton({ launched }: Props) {
  return (
    <Skeleton launched={launched} className="inset-x-0 top-0 h-10">
      <div
        className={cn(
          "terax-skeleton-item flex h-full items-center gap-2",
          IS_MAC ? "pr-2 pl-23" : "pr-0 pl-2",
        )}
      >
        <Bar className="size-5" />
        <Bar className="size-5" />
        <Bar className="ml-4 h-3 w-10" />
        <Bar className="ml-3 h-7 w-20" />
        <Bar className="ml-auto h-7 w-48 rounded-full" />
        <Bar className="size-5" />
        <Bar className="size-5" />
        <Bar className="size-5" />
      </div>
    </Skeleton>
  );
}

export function SidebarSkeleton({ launched }: Props) {
  return (
    <Skeleton launched={launched} className="inset-0 overflow-hidden">
      <div
        className="terax-skeleton-item flex h-8 items-center gap-2 px-3.5"
        style={launchOrder(1)}
      >
        <Bar className="size-3.5 rounded-sm" />
        <Bar className="h-2.5 w-16" />
      </div>
      {Array.from({ length: ROWS }, (_, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed list
          key={index}
          className="terax-skeleton-item flex h-6 items-center gap-2 pr-3 pl-7"
          style={launchOrder(index + 2)}
        >
          <Bar className="size-3.5 rounded-sm" />
          <Bar className="h-2.5" width={`${NAMES[index % NAMES.length]}%`} />
        </div>
      ))}
      <div
        className="terax-skeleton-item absolute inset-x-0 bottom-0 flex h-9 items-center justify-around bg-background px-3"
        style={LAUNCH_ORDER_LAST}
      >
        <Bar className="h-2.5 w-12" />
        <Bar className="h-2.5 w-10" />
        <Bar className="h-2.5 w-14" />
      </div>
    </Skeleton>
  );
}

export function StatusBarSkeleton({ launched }: Props) {
  return (
    <Skeleton launched={launched} className="inset-x-0 bottom-0 h-8">
      <div
        className="terax-skeleton-item flex h-full items-center px-4"
        style={LAUNCH_ORDER_LAST}
      >
        <Bar className="h-2.5 w-16" />
      </div>
    </Skeleton>
  );
}
