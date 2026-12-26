import { cn } from "@/lib/utils";
import type { ReactNode } from "react";

type Props = {
  title: ReactNode;
  description?: string;
  children: ReactNode;
  className?: string;
};

/** One line of a SettingGroup, which draws the surface and the dividers. The
 *  control needs its own `aria-label`; the visible title is not tied to it. */
export function SettingRow({ title, description, children, className }: Props) {
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-6 px-3.5 py-3",
        className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[13px] font-medium">{title}</span>
        {description ? (
          <span className="text-[11.5px] leading-relaxed text-pretty text-muted-foreground">
            {description}
          </span>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center">{children}</div>
    </div>
  );
}
