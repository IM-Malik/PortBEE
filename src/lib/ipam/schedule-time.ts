import type { ScanEvery } from "./types.ts";

/**
 * When a scan schedule's runs fall. Shared with the browser (for "next run"), so no server code.
 * Times are local to whoever calls it: the server for running, the browser for showing.
 */

function at(base: Date, time: string): Date {
  const [hours, minutes] = time.split(":").map(Number);
  const slot = new Date(base);
  slot.setHours(hours, minutes, 0, 0);
  return slot;
}

/** The most recent time a run should have started, at or before `now`. */
export function lastScanSlot(every: ScanEvery, now: Date): Date {
  if (every.kind === "hours") {
    const slot = new Date(now);
    slot.setHours(Math.floor(now.getHours() / every.hours) * every.hours, every.minute, 0, 0);
    if (slot > now) slot.setHours(slot.getHours() - every.hours);
    return slot;
  }
  const slot = at(now, every.time);
  if (every.kind === "daily") {
    if (slot > now) slot.setDate(slot.getDate() - 1);
    return slot;
  }
  slot.setDate(slot.getDate() - ((slot.getDay() - every.weekday + 7) % 7));
  if (slot > now) slot.setDate(slot.getDate() - 7);
  return slot;
}

export function nextScanSlot(every: ScanEvery, now: Date): Date {
  const next = lastScanSlot(every, now);
  if (every.kind === "hours") next.setHours(next.getHours() + every.hours);
  else next.setDate(next.getDate() + (every.kind === "daily" ? 1 : 7));
  return next;
}

export function scanIsDue(
  every: ScanEvery,
  enabled: boolean,
  lastRun: string | null,
  now: Date,
): boolean {
  if (!enabled) return false;
  return lastRun === null || new Date(lastRun) < lastScanSlot(every, now);
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "Every 4 hours, at :15", "Every day at 02:00", "Every Monday at 06:30". */
export function describeEvery(every: ScanEvery): string {
  if (every.kind === "hours") {
    const minute = `:${String(every.minute).padStart(2, "0")}`;
    return every.hours === 1
      ? `Every hour, at ${minute}`
      : `Every ${every.hours} hours, at ${minute}`;
  }
  if (every.kind === "daily") return `Every day at ${every.time}`;
  return `Every ${DAYS[every.weekday] ?? "week"} at ${every.time}`;
}

export { DAYS as WEEKDAYS };
