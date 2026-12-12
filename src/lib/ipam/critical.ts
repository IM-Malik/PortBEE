/**
 * Critical devices (IPAM, Pro and Enterprise). An address ticked Critical is checked on its own,
 * every few minutes, with one setting shared by all of them (Advanced settings). After a number of
 * failed checks in a row it counts as down: a Teams or Slack alert goes out, a reminder every 24
 * hours while it stays down, and one more when it answers again. Unticking Critical stops it all.
 *
 * This file is the logic only (no files, no network), so the pages and the tests can use it.
 */

/** How every critical device is checked. */
export type CriticalCheck = {
  /** Ping (ICMP echo), or a TCP connection to `port`. */
  method: "icmp" | "tcp";
  /** The TCP port. Kept when the method is ping, so switching back keeps it. */
  port: number;
  /** Minutes between checks. At least 1. */
  everyMinutes: number;
  /** Failed checks in a row before the device counts as down. */
  failures: number;
};

export const DEFAULT_CRITICAL_CHECK: CriticalCheck = {
  method: "icmp",
  port: 443,
  everyMinutes: 1,
  failures: 3,
};

export const CRITICAL_MIN_MINUTES = 1;
export const CRITICAL_MAX_MINUTES = 1440;
export const CRITICAL_MAX_FAILURES = 20;
/** While a device stays down, a reminder goes out this often. */
export const CRITICAL_REMIND_MS = 24 * 3_600_000;

function wholeIn(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

/** Reads saved or sent settings, keeping only what makes sense. */
export function cleanCriticalCheck(value: unknown): CriticalCheck {
  const raw = (value && typeof value === "object" ? value : {}) as Partial<CriticalCheck>;
  return {
    method: raw.method === "tcp" ? "tcp" : "icmp",
    port: wholeIn(raw.port, 1, 65535, DEFAULT_CRITICAL_CHECK.port),
    everyMinutes: wholeIn(
      raw.everyMinutes,
      CRITICAL_MIN_MINUTES,
      CRITICAL_MAX_MINUTES,
      DEFAULT_CRITICAL_CHECK.everyMinutes,
    ),
    failures: wholeIn(raw.failures, 1, CRITICAL_MAX_FAILURES, DEFAULT_CRITICAL_CHECK.failures),
  };
}

/** "ICMP" or "TCP 443". */
export function describeCheckMethod(check: CriticalCheck): string {
  return check.method === "tcp" ? `TCP ${check.port}` : "ICMP";
}

/** "ICMP every 1 min, down after 3 failed checks". */
export function describeCriticalCheck(check: CriticalCheck): string {
  return `${describeCheckMethod(check)} every ${check.everyMinutes} min, down after ${check.failures} failed check${check.failures === 1 ? "" : "s"}`;
}

/** What the checker remembers about one critical device. */
export type CriticalState = {
  /** Failed checks in a row. */
  failures: number;
  /** When the current run of failed checks started. */
  firstFailAt: string | null;
  /** Counted as down (failures reached the setting). */
  down: boolean;
  downSince: string | null;
  /** When the last down alert or reminder went out; null: none yet for this outage. */
  lastAlertAt: string | null;
  lastCheckAt: string | null;
  lastOkAt: string | null;
};

export const NEW_STATE: CriticalState = {
  failures: 0,
  firstFailAt: null,
  down: false,
  downSince: null,
  lastAlertAt: null,
  lastCheckAt: null,
  lastOkAt: null,
};

/** What a check result calls for: an alert that it went down, a reminder, or that it is back. */
export type CriticalEvent = "down" | "reminder" | "up" | null;

/**
 * The new state after one check, and the alert it calls for. The caller sets lastAlertAt once a
 * "down" or "reminder" alert has really gone out; until then, every check asks for it again.
 */
export function stepCritical(
  before: CriticalState,
  ok: boolean,
  now: Date,
  check: Pick<CriticalCheck, "failures">,
): { state: CriticalState; event: CriticalEvent } {
  const at = now.toISOString();
  if (ok) {
    // "Back up" only when someone was told it was down.
    const event: CriticalEvent = before.down && before.lastAlertAt ? "up" : null;
    return { state: { ...NEW_STATE, lastCheckAt: at, lastOkAt: at }, event };
  }
  const failures = before.failures + 1;
  const firstFailAt = before.firstFailAt ?? at;
  const down = before.down || failures >= check.failures;
  const state: CriticalState = {
    ...before,
    failures,
    firstFailAt,
    down,
    downSince: down ? (before.downSince ?? firstFailAt) : null,
    lastCheckAt: at,
  };
  if (!down) return { state, event: null };
  if (!before.lastAlertAt) return { state, event: "down" };
  const since = now.getTime() - Date.parse(before.lastAlertAt);
  return { state, event: since >= CRITICAL_REMIND_MS ? "reminder" : null };
}

/** "25 min", "3 h 10 min", "2 days 4 h". */
export function durationWords(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest ? `${hours} h ${rest} min` : `${hours} h`;
  }
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return `${days} day${days === 1 ? "" : "s"}${rest ? ` ${rest} h` : ""}`;
}

/** One critical device as the IPAM page shows it. */
export type CriticalDevice = {
  ip: string;
  netId: string;
  cidr: string;
  netName: string;
  /** The address's note, or else its hostname from the last scan. */
  label: string;
  status: "up" | "down" | "failing" | "waiting";
  failures: number;
  downSince: string | null;
  lastCheckAt: string | null;
  lastOkAt: string | null;
};

/** Everything the critical devices settings show. */
export type CriticalInfo = {
  check: CriticalCheck;
  /** The license includes Advanced settings: checks run. */
  licensed: boolean;
  /** Where alerts go: a webhook saved in Certs & Licenses → Alerts, and a license that sends. */
  webhook: { configured: boolean; kind: "teams" | "slack" | "other" | null; on: boolean };
  devices: CriticalDevice[];
};
