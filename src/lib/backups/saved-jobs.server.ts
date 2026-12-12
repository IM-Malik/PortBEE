import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { backupJobLimitMessage, FEATURES, hasRoom, isLocked, lockedMessage } from "../edition.ts";
import { hasFeature } from "../license/store.server.ts";
import type { Limits } from "../license/types.ts";
import { activeBackupDevices, listBackupDevices } from "./devices.server.ts";
import { runBackups, type RunReporter } from "./run.server.ts";
import { checkCommands, loadSettings, readStore, updateStore } from "./settings.server.ts";
import { open, seal } from "../crypto/secret-box.server.ts";
import { VENDORS, vendorProfile, type VendorId } from "../vendors/catalog.ts";
import { formatSwitchLine } from "../switches/parse.ts";
import type { BackupJob, BackupJobInput, RunResult } from "./types.ts";

/**
 * Saved backup jobs, in data/backup-jobs.json. Manual jobs are run with a click; scheduled jobs
 * by the scheduler (see scheduler.server.ts) while they are switched on. The single schedule of
 * older versions ("back up every device") becomes a scheduled job named "All devices".
 */
const file = () => path.join(process.cwd(), "data", "backup-jobs.json");
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const migrated = new Set<string>();

export async function loadJobs(): Promise<BackupJob[]> {
  await migrateOnce();
  let jobs: BackupJob[];
  try {
    const parsed = JSON.parse(await readFile(file(), "utf8")) as { jobs?: unknown };
    jobs = Array.isArray(parsed.jobs)
      ? (parsed.jobs as BackupJob[]).filter((job) => job && typeof job.id === "string")
      : [];
  } catch {
    return [];
  }
  // Older jobs may still carry a "copy" choice: sending backups elsewhere is now Settings → Data
  // storage, for every backup, so it is simply no longer read.
  return jobs;
}

async function write(jobs: BackupJob[]) {
  await mkdir(path.dirname(file()), { recursive: true });
  const temp = `${file()}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify({ jobs }, null, 2), { mode: 0o600 });
  await rename(temp, file());
}

// One change at a time, so two quick saves never overwrite each other.
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => undefined);
  return run;
}

/** Why the license stops this job, or null. Jobs past the limit, in saved order, are locked. */
export function jobLockReason(jobs: BackupJob[], id: string, limits: Limits): string | null {
  const index = jobs.findIndex((job) => job.id === id);
  if (index < 0) return null;
  if (limits.backupJobs === 0) return backupJobLimitMessage(limits);
  return isLocked(index, limits.backupJobs)
    ? lockedMessage(`The job "${jobs[index].name}"`, limits)
    : null;
}

/** Makes a job, or changes one. */
export function saveJob(input: BackupJobInput, limits: Limits, by: string): Promise<BackupJob> {
  return exclusive(async () => {
    const jobs = await loadJobs();
    const existing = input.id ? jobs.find((job) => job.id === input.id) : undefined;
    if (input.id && !existing) throw new Error("That job was deleted. Reload the page.");
    if (existing) {
      const locked = jobLockReason(jobs, existing.id, limits);
      if (locked) throw new Error(locked);
    } else if (limits.backupJobs === 0 || !hasRoom(limits.backupJobs, jobs.length)) {
      throw new Error(backupJobLimitMessage(limits));
    }
    const name = input.name.trim().replace(/\s+/g, " ");
    if (!name) throw new Error("Give the job a name.");
    if (name.length > 60) throw new Error("Use 60 characters or fewer.");
    if (
      jobs.some((job) => job.id !== existing?.id && job.name.toLowerCase() === name.toLowerCase())
    ) {
      throw new Error(`There is already a job called "${name}".`);
    }
    const devices =
      input.devices === "all"
        ? "all"
        : [...new Set(input.devices.map((ip) => ip.trim()).filter(Boolean))];
    if (devices !== "all" && devices.length === 0)
      throw new Error("Pick the devices this job backs up.");
    let schedule = null;
    let lastScheduledRun = existing?.lastScheduledRun ?? null;
    if (input.kind === "scheduled") {
      if (!(await hasFeature(FEATURES.scheduledBackups)))
        throw new Error("Scheduled jobs need PortBee Pro or Enterprise.");
      if (!input.schedule || !TIME.test(input.schedule.time))
        throw new Error("Pick a time like 02:00.");
      schedule = {
        enabled: input.schedule.enabled,
        frequency: input.schedule.frequency,
        time: input.schedule.time,
        weekday: Math.min(6, Math.max(0, Math.round(input.schedule.weekday))),
      };
      // Switching it on starts counting from now, so it does not fire at once for a time already past today.
      if (schedule.enabled && !(existing?.schedule?.enabled ?? false))
        lastScheduledRun = new Date().toISOString();
    }
    // Scheduled jobs can't ask anyone, so they use the default account or their own login.
    const login = input.kind === "scheduled" && input.login === "ask" ? "account" : input.login;
    const ownLogin = login === "own" ? cleanOwnLogin(input.ownLogin, existing) : null;
    const commands = input.commands ? await cleanCommands(input.commands) : null;
    const job: BackupJob = {
      id: existing?.id ?? randomUUID(),
      name,
      kind: input.kind,
      devices,
      login,
      ownLogin,
      commands,
      schedule,
      lastScheduledRun,
      lastRun: existing?.lastRun ?? null,
      createdBy: existing?.createdBy ?? by,
      updated: new Date().toISOString(),
    };
    await write(existing ? jobs.map((item) => (item.id === job.id ? job : item)) : [...jobs, job]);
    return job;
  });
}

/** A job's own login: the password is encrypted; left empty, the one saved before is kept. */
function cleanOwnLogin(
  input: BackupJobInput["ownLogin"],
  existing: BackupJob | undefined,
): BackupJob["ownLogin"] {
  const username = input?.username.trim() ?? "";
  if (!username) throw new Error("Type the username this job logs in with.");
  if (username.length > 80) throw new Error("Keep the username to 80 characters.");
  if (input?.password) return { username, password: seal(input.password) };
  if (existing?.ownLogin?.password) return { username, password: existing.ownLogin.password };
  throw new Error("Type the password this job logs in with.");
}

/** A job's own commands: each vendor's list is held to that vendor's read-only rules. */
async function cleanCommands(
  input: NonNullable<BackupJobInput["commands"]>,
): Promise<BackupJob["commands"]> {
  if (!(await hasFeature(FEATURES.backupCommands)))
    throw new Error("A job's own commands need PortBee Pro or Enterprise.");
  const out: Partial<Record<VendorId, string[]>> = {};
  for (const vendor of VENDORS) {
    const list = input[vendor.id];
    if (!list) continue;
    const lines = list.map((line) => line.trim()).filter(Boolean);
    if (!lines.length) continue;
    try {
      out[vendor.id] = checkCommands(lines, vendor.id);
    } catch (err) {
      throw new Error(
        `${vendorProfile(vendor.id).short}: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
  }
  if (!Object.keys(out).length)
    throw new Error("Type at least one command, or use the default commands.");
  return out;
}

/** The job as the browser may see it: its own login without the password. */
export function publicJob(
  job: BackupJob,
): Omit<BackupJob, "ownLogin"> & { ownLogin: { username: string } | null } {
  return { ...job, ownLogin: job.ownLogin ? { username: job.ownLogin.username } : null };
}

/** Switches a scheduled job on or off. */
export function setJobEnabled(id: string, enabled: boolean, limits: Limits): Promise<BackupJob> {
  return exclusive(async () => {
    const jobs = await loadJobs();
    const job = jobs.find((item) => item.id === id);
    if (!job?.schedule) throw new Error("That scheduled job was deleted. Reload the page.");
    if (enabled) {
      const locked = jobLockReason(jobs, id, limits);
      if (locked) throw new Error(locked);
      if (!(await hasFeature(FEATURES.scheduledBackups)))
        throw new Error("Scheduled jobs need PortBee Pro or Enterprise.");
    }
    const next: BackupJob = {
      ...job,
      schedule: { ...job.schedule, enabled },
      lastScheduledRun:
        enabled && !job.schedule.enabled ? new Date().toISOString() : job.lastScheduledRun,
      updated: new Date().toISOString(),
    };
    await write(jobs.map((item) => (item.id === id ? next : item)));
    return next;
  });
}

export function deleteJob(id: string): Promise<BackupJob | null> {
  return exclusive(async () => {
    const jobs = await loadJobs();
    const gone = jobs.find((job) => job.id === id) ?? null;
    if (gone) await write(jobs.filter((job) => job.id !== id));
    return gone;
  });
}

async function update(id: string, change: (job: BackupJob) => BackupJob) {
  await exclusive(async () => {
    const jobs = await loadJobs();
    await write(jobs.map((job) => (job.id === id ? change(job) : job)));
  });
}

export const markJobScheduled = (id: string, at: string) =>
  update(id, (job) => ({ ...job, lastScheduledRun: at }));

/**
 * Backs up a job's devices. `login` is the clicker's own login for a job that asks for one;
 * otherwise the saved backup account is used. Devices removed from the list since, and devices
 * over the license limit, are skipped and named in the log.
 */
export async function runJob(
  job: BackupJob,
  login: { username: string; password: string } | null,
  by: string | null,
  how: "manual" | "scheduled",
  report?: RunReporter,
  signal?: AbortSignal,
  who?: { user: string | null; address: string | null },
  /** Who clicked (a job that asks uses their device logins, their own first). */
  clicker: string | null = null,
): Promise<RunResult[]> {
  const active = await activeBackupDevices();
  let targets = active;
  if (job.devices !== "all") {
    const wanted = new Set(job.devices);
    targets = active.filter((device) => wanted.has(device.ip));
    const known = new Set((await listBackupDevices()).map((device) => device.ip));
    const gone = job.devices.filter((ip) => !known.has(ip));
    const over = job.devices.filter(
      (ip) => known.has(ip) && !targets.some((device) => device.ip === ip),
    );
    if (gone.length)
      report?.log("warn", `Skipped, no longer in the device list: ${gone.join(", ")}.`);
    if (over.length)
      report?.log("warn", `Skipped, over the license's device limit: ${over.join(", ")}.`);
  }
  if (!targets.length)
    throw new Error(
      "None of this job's devices can be backed up (removed from the list, or over the limit).",
    );
  // The job's own login; a login typed by whoever clicked; or each device's login (Devices page):
  // for a job that asks, the clicker's (their own first); otherwise, and when scheduled, the shared ones.
  const own =
    job.login === "own" && job.ownLogin
      ? { username: job.ownLogin.username, password: open(job.ownLogin.password) }
      : null;
  if (job.login === "own" && !own)
    throw new Error("This job's own login is missing. Edit the job and type it again.");
  const fixed = own ?? (job.login === "ask" ? login : null);
  const { loginResolver } = await import("../devices/logins.server.ts");
  const perDevice = fixed ? null : await loginResolver(job.login === "ask" ? clicker : null);
  const account = fixed ?? ((ip: string) => perDevice!(ip));
  const loginText = own
    ? `own login ${own.username}`
    : fixed
      ? `as ${fixed.username}`
      : job.login === "ask"
        ? `with ${clicker ?? "the clicker"}'s device logins`
        : "with shared device logins";
  const settings = await loadSettings();
  // The job's own commands for the vendors it has them for; the default ones for the rest.
  const commands = job.commands ? { ...settings.commands, ...job.commands } : settings.commands;
  if (job.commands) report?.log("info", "Uses this job's own commands.");
  const results: RunResult[] = await runBackups(
    targets.map((device) => formatSwitchLine(device)),
    account,
    commands,
    settings.keep,
    how,
    by,
    signal,
    report,
    settings.atOnce,
  );
  const ok = results.filter((row) => row.ok).length;
  await update(job.id, (current) => ({
    ...current,
    lastRun: {
      at: new Date().toISOString(),
      state: signal?.aborted ? "cancelled" : "done",
      ok,
      total: results.length,
    },
  }));
  const { audit } = await import("../audit/log.server.ts");
  const failed = results.filter((row) => !row.ok);
  await audit(
    "backup.run",
    `job "${job.name}" (${how}, ${loginText}${job.commands ? ", own commands" : ""}): ${results.length} ${results.length === 1 ? "device" : "devices"}, ${results.filter((row) => row.changed).length} changed, ${failed.length} failed${failed.length ? ` (${failed.map((row) => row.name).join(", ")})` : ""}`,
    who ?? { user: by, address: null },
  );
  return results;
}

// ---- The single schedule of older versions --------------------------------------------------

async function migrateOnce() {
  const dir = process.cwd();
  if (migrated.has(dir)) return;
  migrated.add(dir);
  try {
    await readFile(file());
    return;
  } catch {
    // No jobs file yet.
  }
  const stored = await readStore();
  const old = stored.schedule;
  if (!old?.enabled) return;
  const job: BackupJob = {
    id: randomUUID(),
    name: "All devices",
    kind: "scheduled",
    devices: "all",
    login: "account",
    schedule: {
      enabled: true,
      frequency: old.frequency ?? "daily",
      time: old.time ?? "02:00",
      weekday: old.weekday ?? 1,
    },
    lastScheduledRun: stored.lastScheduledRun ?? null,
    lastRun: null,
    createdBy: null,
    updated: new Date().toISOString(),
  };
  await write([job]);
  // The old schedule is now this job; it no longer runs on its own.
  await updateStore((latest) =>
    latest.schedule ? { ...latest, schedule: { ...latest.schedule, enabled: false } } : null,
  );
  console.log(`[backups] The backup schedule is now the scheduled job "All devices".`);
}
