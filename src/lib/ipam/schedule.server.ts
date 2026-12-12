import path from "node:path";
import { canScan, parseCidr } from "./cidr.ts";
import { scanIsDue } from "./schedule-time.ts";
import { loadNets } from "./store.server.ts";
import {
  SCAN_HOURS,
  type IpamNet,
  type ScanEvery,
  type ScanRunResult,
  type ScanSchedule,
} from "./types.ts";
import { readJsonFile, withFileLock, writeJsonFile } from "../files/json-file.server.ts";
import { holdRunLock } from "../files/run-lock.server.ts";

/**
 * Scheduled IPAM scans: named sets of subnets, each scanned on its own schedule by a timer inside the
 * server (checked once a minute). Free in every edition; subnets past the license's subnet limit are
 * locked as everywhere else, so a schedule reports them as not scanned. A run missed while the server
 * was off happens once, as soon as it is back.
 */
const file = () => path.join(process.cwd(), "data", "ipam-schedules.json");
const lockFile = () => path.join(process.cwd(), "data", ".ipam-schedule.lock");

/** No file yet: no schedules. A file that can't be read throws, so a save never replaces it (C-1). */
export async function loadSchedules(): Promise<ScanSchedule[]> {
  const parsed = await readJsonFile<{ schedules?: ScanSchedule[] }>(file(), () => ({
    schedules: [],
  }));
  return Array.isArray(parsed.schedules)
    ? parsed.schedules.filter((row) => row && typeof row.id === "string")
    : [];
}

async function saveSchedules(schedules: ScanSchedule[]): Promise<void> {
  await writeJsonFile(file(), { schedules }, { mode: 0o644 });
}

/** Read, change and write the schedules one change at a time (C-2). */
function locked<T>(work: () => Promise<T>): Promise<T> {
  return withFileLock(file(), work);
}

/** Change one schedule as it is on disk now (a run may have finished meanwhile). */
function update(id: string, change: (row: ScanSchedule) => ScanSchedule): Promise<ScanSchedule> {
  return locked(async () => {
    const all = await loadSchedules();
    const row = all.find((item) => item.id === id);
    if (!row) throw new Error("That schedule is gone.");
    const next = change(row);
    await saveSchedules(all.map((item) => (item.id === id ? next : item)));
    return next;
  });
}

/** Subnets a schedule can scan: ones with no smaller subnets under them, small enough to ping. */
export function scannable(nets: IpamNet[]): IpamNet[] {
  return nets.filter((net) => {
    if (nets.some((row) => row.parentId === net.id)) return false;
    const cidr = parseCidr(net.cidr);
    return !("error" in cidr) && canScan(cidr);
  });
}

function checkEvery(every: ScanEvery): ScanEvery {
  const time = (value: string) => {
    const match = /^(\d{2}):(\d{2})$/.exec(value);
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59)
      throw new Error("Pick a time like 02:00.");
    return value;
  };
  if (every.kind === "hours") {
    if (!(SCAN_HOURS as readonly number[]).includes(every.hours))
      throw new Error(`Every ${SCAN_HOURS.join(", ")} hours.`);
    if (!Number.isInteger(every.minute) || every.minute < 0 || every.minute > 59)
      throw new Error("Pick a minute from 0 to 59.");
    return { kind: "hours", hours: every.hours, minute: every.minute };
  }
  if (every.kind === "daily") return { kind: "daily", time: time(every.time) };
  if (!Number.isInteger(every.weekday) || every.weekday < 0 || every.weekday > 6)
    throw new Error("Pick a day of the week.");
  return { kind: "weekly", weekday: every.weekday, time: time(every.time) };
}

export type ScheduleInput = {
  id?: string;
  name: string;
  subnetIds: string[];
  every: ScanEvery;
  enabled: boolean;
};

export async function saveSchedule(input: ScheduleInput, by: string | null): Promise<ScanSchedule> {
  const name = input.name.trim();
  if (!name) throw new Error("Give the schedule a name.");
  if (name.length > 60) throw new Error("Use 60 characters or fewer.");
  return locked(async () => {
    const all = await loadSchedules();
    if (all.some((row) => row.id !== input.id && row.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`There is already a schedule called "${name}".`);
    }
    const nets = await loadNets();
    const ok = new Set(scannable(nets).map((net) => net.id));
    const subnetIds = [...new Set(input.subnetIds)];
    for (const id of subnetIds) {
      if (ok.has(id)) continue;
      const net = nets.find((row) => row.id === id);
      throw new Error(
        net
          ? `${net.cidr} can't be scanned: it is too big to ping or has smaller subnets under it.`
          : "A chosen subnet no longer exists.",
      );
    }
    if (!subnetIds.length) throw new Error("Choose at least one subnet.");
    const every = checkEvery(input.every);
    const now = new Date().toISOString();
    const old = input.id ? all.find((row) => row.id === input.id) : undefined;
    if (input.id && !old) throw new Error("That schedule is gone.");
    // Counting starts now when it is new or switched on, or when its timing changed: no run for a slot already past.
    const restart =
      !old ||
      (input.enabled && !old.enabled) ||
      JSON.stringify(old.every) !== JSON.stringify(every);
    const row: ScanSchedule = {
      id: old?.id ?? crypto.randomUUID(),
      name,
      subnetIds,
      every,
      enabled: input.enabled,
      lastScheduledRun: restart ? now : (old?.lastScheduledRun ?? now),
      lastRun: old?.lastRun ?? null,
      createdBy: old?.createdBy ?? by,
      createdAt: old?.createdAt ?? now,
    };
    await saveSchedules(old ? all.map((item) => (item.id === row.id ? row : item)) : [...all, row]);
    return row;
  });
}

export async function setScheduleEnabled(id: string, enabled: boolean): Promise<ScanSchedule> {
  return update(id, (row) => ({
    ...row,
    enabled,
    lastScheduledRun: enabled && !row.enabled ? new Date().toISOString() : row.lastScheduledRun,
  }));
}

export function deleteSchedule(id: string): Promise<ScanSchedule> {
  return locked(async () => {
    const all = await loadSchedules();
    const row = all.find((item) => item.id === id);
    if (!row) throw new Error("That schedule is gone.");
    await saveSchedules(all.filter((item) => item.id !== id));
    return row;
  });
}

/** For tests: pretend the schedule last ran at `at`. */
export async function markScheduled(id: string, at: string): Promise<void> {
  await update(id, (row) => ({ ...row, lastScheduledRun: at }));
}

/** Which schedule is running now, so the page can say so and a second run is not started. */
let runningId: string | null = null;
export function runningSchedule(): string | null {
  return runningId;
}

/**
 * Scans the schedule's subnets one after another. A failing subnet is reported and the rest still run.
 * MAC addresses from switches use the backup account saved in Config Backups, when there is one.
 */
type Scanner = (
  id: string,
  login: ((ip: string) => { username: string; password: string } | null) | null,
) => Promise<IpamNet>;

/** The real scan. Loaded on first use: it pings, so tests pass their own. */
const realScan: Scanner = async (id, login) => (await import("./scan.server")).scanNet(id, login);

export async function runSchedule(
  schedule: ScanSchedule,
  how: "scheduled" | "manual",
  scanNet: Scanner = realScan,
): Promise<ScanRunResult> {
  if (runningId) throw new Error("A scheduled scan is already running. Try again when it is done.");
  runningId = schedule.id;
  const result: ScanRunResult = {
    at: new Date().toISOString(),
    finishedAt: null,
    scanned: 0,
    up: 0,
    failed: [],
    missing: 0,
    how,
  };
  try {
    const { audit } = await import("../audit/log.server.ts");
    // A scheduled scan reads the core switches' ARP tables with their shared device logins.
    const { loginResolver } = await import("../devices/logins.server.ts");
    const login = await loginResolver(null).catch(() => null);
    for (const id of schedule.subnetIds) {
      const net = (await loadNets()).find((row) => row.id === id);
      if (!net) {
        result.missing += 1;
        continue;
      }
      try {
        const scanned = await scanNet(id, login);
        const up = scanned.hosts.filter((host) => host.status === "up").length;
        result.scanned += 1;
        result.up += up;
        // A run started by hand is recorded under whoever clicked; the timer's under no one.
        await audit(
          "ipam.scan",
          `${scanned.cidr} · ${up} up (${how === "scheduled" ? "scheduled" : "run now"}: ${schedule.name})`,
          how === "scheduled" ? { user: null, address: null } : undefined,
        );
      } catch (err) {
        result.failed.push({
          cidr: net.cidr,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  } finally {
    result.finishedAt = new Date().toISOString();
    runningId = null;
    await update(schedule.id, (row) => ({ ...row, lastRun: result })).catch(() => undefined);
  }
  return result;
}

let ticking = false;

/** Runs every schedule that is due. Called once a minute. */
export async function scanTick(
  now = new Date(),
  scanNet: Scanner = realScan,
): Promise<"ran" | "idle"> {
  if (ticking || runningId) return "idle";
  const due = (all: ScanSchedule[]) =>
    all.filter((row) => scanIsDue(row.every, row.enabled, row.lastScheduledRun, now));
  if (!due(await loadSchedules()).length) return "idle";
  ticking = true;
  const release = await holdRunLock(lockFile());
  if (!release) {
    ticking = false;
    return "idle";
  }
  let ran = false;
  try {
    // Read again under the lock: another copy may have just run them.
    for (const schedule of due(await loadSchedules())) {
      // Marked first, so a slow or failing run is not started again a minute later.
      await markScheduled(schedule.id, now.toISOString());
      await runSchedule(schedule, "scheduled", scanNet);
      ran = true;
    }
  } catch (err) {
    console.error("[ipam] scheduled scan failed:", err instanceof Error ? err.message : err);
  } finally {
    await release();
    ticking = false;
  }
  return ran ? "ran" : "idle";
}

let timer: ReturnType<typeof setInterval> | null = null;

export function ensureScanScheduler() {
  const shared = globalThis as { __portbeeScanScheduler?: boolean };
  if (timer || shared.__portbeeScanScheduler) return;
  shared.__portbeeScanScheduler = true;
  console.log("[ipam] scan schedule checker started");
  timer = setInterval(() => void scanTick(), 60_000);
  timer.unref?.();
  setTimeout(() => void scanTick(), 8_000).unref?.();
}
