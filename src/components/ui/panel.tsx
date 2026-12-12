import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A titled box. The title row can hold actions on the right. */
export function Panel({
  title,
  actions,
  children,
  className,
  bodyClassName,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section
      className={cn("pn-panel rounded-lg border border-border bg-surface shadow-panel", className)}
    >
      {title || actions ? (
        <header className="pn-panel-head flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-4 py-2">
          <h2 className="pn-panel-title text-sm font-semibold text-fg">{title}</h2>
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </header>
      ) : null}
      {children != null && children !== false ? (
        <div className={cn("p-4", bodyClassName)}>{children}</div>
      ) : null}
    </section>
  );
}

/** A label above a form control. */
export function Field({
  label,
  hint,
  children,
  className,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={cn("flex flex-col gap-1.5", className)}>
      <span className="text-[13px] font-medium text-fg">{label}</span>
      {children}
      {hint ? <span className="text-xs text-muted">{hint}</span> : null}
    </label>
  );
}
