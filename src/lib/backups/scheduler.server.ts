import path from "node:path";
import { FEATURES } from "../edition.ts";
import { currentLimits, hasFeature } from "../license/store.server.ts";
import { runningJob, startJob } from "./jobs.server.ts";
import { jobLockReason, loadJobs, markJobScheduled, runJob } from "./saved-jobs.server.ts";
import type { BackupJob, Schedule } from "./types.ts";
import { holdRunLock } from "../files/run-lock.server.ts";

/**
 * Scheduled backup jobs (Pro). A timer inside the server checks once a minute whether a switched-on
 * job is due, and runs the due ones one after another. A run missed while the server was off happens
 * as soon as it is back. Times are the server's.
 */
let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

export function ensureScheduler() {
  // The renewal checks (Certs & Licenses) start together with the backup schedule.
  void import("../renewals/checker.server.ts")
    .then((mod) => mod.ensureRenewalChecker())
    .catch((err: unknown) => console.error("[renewals] could not start the daily checks:", err));
  // Scheduled IPAM scans and the daily clean-up of old backups and audit entries start with it too.
  void import("../ipam/schedule.server.ts")
    .then((mod) => mod.ensureScanScheduler())
    .catch((err: unknown) => console.error("[ipam] could not start the scan schedule:", err));
  void import("../ipam/critical.server.ts")
    .then((mod) => mod.ensureCriticalChecker())
    .catch((err: unknown) =>
      console.error("[ipam] could not start the critical device checks:", err),
    );
  void import("../storage/sync.server.ts")
    .then((mod) => mod.ensureSender())
    .catch((err: unknown) => console.error("[storage] could not start sending to storage:", err));
  void import("../retention/retention.server.ts")
    .then((mod) => mod.ensureRetention())
    .catch((err: unknown) => console.error("[retention] could not start the daily clean-up:", err));
  // The dev server can load this file twice (once per module graph); one checker is enough.
  const shared = globalThis as { __portbeeScheduler?: boolean };
  if (timer || shared.__portbeeScheduler) return;
  shared.__portbeeScheduler = true;
  console.log("[backups] schedule checker started");
  timer = setInterval(() => void tick(), 60_000);
  timer.unref?.();
  // A first look shortly after start, so a missed run is not delayed a whole minute.
  setTimeout(() => void tick(), 5_000).unref?.();
}

/** The most recent time the schedule says a run should have started, at or before `now`. */
export function lastSlot(schedule: Schedule, now: Date): Date {
  const [hours, minutes] = schedule.time.split(":").map(Number);
  const slot = new Date(now);
  slot.setHours(hours, minutes, 0, 0);
  if (schedule.frequency === "daily") {
    if (slot > now) slot.setDate(slot.getDate() - 1);
    return slot;
  }
  const back = (slot.getDay() - schedule.weekday + 7) % 7;
  slot.setDate(slot.getDate() - back);
  if (slot > now) slot.setDate(slot.getDate() - 7);
  return slot;
}

export function nextSlot(schedule: Schedule, now: Date): Date {
  const next = lastSlot(schedule, now);
  next.setDate(next.getDate() + (schedule.frequency === "daily" ? 1 : 7));
  return next;
}

export function isDue(schedule: Schedule, lastRun: string | null, now: Date): boolean {
  if (!schedule.enabled) return false;
  const slot = lastSlot(schedule, now);
  return lastRun === null || new Date(lastRun) < slot;
}

// A lock file, so two copies of the scheduler (for example after a hot reload) never run at once.
const lockFile = () => path.join(process.cwd(), "data", "backups", ".schedule.lock");

/** Scheduled jobs that should run now: switched on, due, and allowed by the license. */
async function dueJobs(now: Date): Promise<BackupJob[]> {
  const jobs = await loadJobs();
  const limits = await currentLimits(now);
  return jobs.filter(
    (job) =>
      job.schedule &&
      isDue(job.schedule, job.lastScheduledRun, now) &&
      !jobLockReason(jobs, job.id, limits),
  );
}

export async function tick(now = new Date()): Promise<"ran" | "idle"> {
  if (running) return "idle";
  // Cheap check first: nothing to do most minutes.
  if (!(await dueJobs(now)).length) return "idle";
  running = true;
  const release = await holdRunLock(lockFile());
  if (!release) {
    running = false;
    return "idle";
  }
  let ran = false;
  try {
    if (!(await hasFeature(FEATURES.scheduledBackups))) return "idle";
    // A device with no login is reported by the job's run (the others are still backed up).
    // Read again under the lock: another copy may have just run them.
    for (const job of await dueJobs(now)) {
      // A backup started by hand is still going: try again next minute.
      if (runningJob()) break;
      // Marked first, so a slow or failing run is not started again a minute later.
      await markJobScheduled(job.id, now.toISOString());
      // Run as a run the page can follow, so someone opening Config Backups meanwhile sees it.
      await startJob(
        "scheduled",
        null,
        (report, signal) => runJob(job, null, null, "scheduled", report, signal),
        job.name,
      ).finished;
      ran = true;
    }
    return ran ? "ran" : "idle";
  } catch (err) {
    console.error("[backups] scheduled run failed:", err instanceof Error ? err.message : err);
    return ran ? "ran" : "idle";
  } finally {
    await release();
    running = false;
  }
}
