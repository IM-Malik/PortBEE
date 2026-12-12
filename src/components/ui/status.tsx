import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type StatusKind = "up" | "down" | "idle" | "off";

const LED: Record<StatusKind, string> = {
  up: "bg-up-led shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-up-led)_22%,transparent)]",
  down: "bg-down-led shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-down-led)_22%,transparent)]",
  idle: "bg-idle-led shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-idle-led)_22%,transparent)]",
  off: "bg-faint/50",
};

const TEXT: Record<StatusKind, string> = {
  up: "text-up",
  down: "text-down",
  idle: "text-idle",
  off: "text-muted",
};

/** A status light, like the LED next to a switch port, with its label. */
export function Status({ kind, children }: { kind: StatusKind; children: ReactNode }) {
  return (
    <span
      className={cn("pn-status inline-flex items-center gap-2 text-sm font-medium", TEXT[kind])}
    >
      <span className={cn("pn-led size-2 shrink-0 rounded-full", LED[kind])} aria-hidden="true" />
      {children}
    </span>
  );
}

/** A status light with a count, for result summaries. */
export function Tally({
  kind,
  count,
  children,
}: {
  kind: StatusKind;
  count: number;
  children: ReactNode;
}) {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-muted">
      <span className={cn("size-2 shrink-0 rounded-full", LED[kind])} aria-hidden="true" />
      {children}
      <span className="font-semibold tabular-nums text-fg">{count}</span>
    </span>
  );
}
