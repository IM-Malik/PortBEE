import { ChevronRight, SlidersHorizontal } from "lucide-react";
import type { ReactNode } from "react";
import { LockedNote } from "@/components/locked-note";
import { FEATURES, planFor } from "@/lib/edition";
import { useAdvanced } from "@/lib/license/use-advanced";
import { cn } from "@/lib/utils";

/**
 * A tool's Advanced settings: folded away by default, so the tool itself stays simple. On
 * Community it can be opened to see what it holds, but the settings are locked.
 *
 * `summary`: one short line of what is set now (e.g. "ICMP + TCP 443"), shown while folded.
 * `locked`: what the section offers, in words, for the locked note on Community.
 */
export function AdvancedSection({
  summary,
  locked,
  children,
  className,
  defaultOpen = false,
}: {
  summary?: ReactNode;
  locked: ReactNode;
  children: ReactNode;
  className?: string;
  defaultOpen?: boolean;
}) {
  const unlocked = useAdvanced();
  return (
    <details
      className={cn("group rounded-md border border-border bg-surface", className)}
      open={defaultOpen || undefined}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm text-muted hover:text-fg [&::-webkit-details-marker]:hidden">
        <ChevronRight
          className="size-4 shrink-0 transition-transform group-open:rotate-90"
          aria-hidden="true"
        />
        <SlidersHorizontal className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="font-medium text-fg">Advanced settings</span>
        {unlocked ? (
          summary ? (
            <span className="min-w-0 truncate text-xs text-muted">· {summary}</span>
          ) : null
        ) : (
          <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent">
            {planFor(FEATURES.advanced)}
          </span>
        )}
      </summary>
      <div className="border-t border-border px-3 py-3">
        {unlocked ? children : <LockedNote feature={FEATURES.advanced}>{locked}</LockedNote>}
      </div>
    </details>
  );
}
