import { Lock } from "lucide-react";
import type { ReactNode } from "react";
import { planFor, type Feature } from "@/lib/edition";

/** Shown in place of a paid feature the current license does not include. */
export function LockedNote({ feature, children }: { feature: Feature; children: ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-md border border-border bg-raised/60 px-4 py-3 text-sm text-muted">
      <Lock className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden="true" />
      <div className="leading-relaxed">
        <span className="mr-2 rounded bg-accent-soft px-1.5 py-0.5 text-xs font-medium text-accent">
          {planFor(feature)}
        </span>
        {children} Add a license in Settings → License to turn it on.
      </div>
    </div>
  );
}
