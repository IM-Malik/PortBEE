import type { ReactNode } from "react";

export function Empty({ title, children }: { title?: string; children?: ReactNode }) {
  return (
    <div className="pn-empty flex flex-col items-center gap-1 px-4 py-12 text-center">
      {title ? <p className="pn-empty-title text-sm font-medium text-fg">{title}</p> : null}
      {children ? <p className="max-w-sm text-sm text-muted">{children}</p> : null}
    </div>
  );
}
