/**
 * One way to show dates and times everywhere: 24-hour and unambiguous, e.g. "25 Nov 2026, 02:00".
 * The same for every viewer, so a time on one card reads the same as on the next.
 */
const DATE: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" };
const TIME: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };

function parse(value: string | number | Date | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "25 Nov 2026, 02:00" (or `fallback` for no date or a bad one). */
export function formatDateTime(
  value: string | number | Date | null | undefined,
  fallback = "—",
): string {
  const date = parse(value);
  return date ? date.toLocaleString("en-GB", { ...DATE, ...TIME }) : fallback;
}

/** "25 Nov 2026". */
export function formatDate(
  value: string | number | Date | null | undefined,
  fallback = "—",
): string {
  const date = parse(value);
  return date ? date.toLocaleDateString("en-GB", DATE) : fallback;
}

/** "02:00:07", for the lines of a run's log. */
export function formatClock(
  value: string | number | Date | null | undefined,
  fallback = "",
): string {
  const date = parse(value);
  return date ? date.toLocaleTimeString("en-GB", { ...TIME, second: "2-digit" }) : fallback;
}
