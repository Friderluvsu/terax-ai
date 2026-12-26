import type { ReactNode } from "react";

export function GroupLabel({ children }: { children: ReactNode }) {
  return (
    <h2 className="text-[12px] font-medium text-muted-foreground">
      {children}
    </h2>
  );
}

type Props = {
  title?: string;
  /** Control shown at the end of the title line. */
  action?: ReactNode;
  children: ReactNode;
};

/** Related settings as one list: rows share a surface and are split by hairlines. */
export function SettingGroup({ title, action, children }: Props) {
  return (
    <section className="flex flex-col gap-2">
      {title ? (
        <div className="flex items-center justify-between gap-3">
          <GroupLabel>{title}</GroupLabel>
          {action}
        </div>
      ) : null}
      <div className="flex flex-col divide-y divide-border/60 overflow-hidden rounded-lg border border-border/60 bg-card/60">
        {children}
      </div>
    </section>
  );
}
