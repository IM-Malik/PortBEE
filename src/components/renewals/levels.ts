import type { Level } from "@/lib/renewals/logic";

/** The small dot for the same levels (the Ending soon filters). */
export const LEVEL_DOT: Record<Level, string> = {
  expired: "bg-down-led",
  week: "border-2 border-down-led bg-transparent",
  month: "bg-idle-led",
  quarter: "bg-faint",
  ok: "bg-transparent",
};
