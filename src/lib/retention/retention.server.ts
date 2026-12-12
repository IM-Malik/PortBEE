import path from "node:path";
import { pruneAudit } from "../audit/log.server.ts";
import { allCopies, deleteCopy, readCopyMeta } from "../backups/copies.server.ts";
import type { RetentionCounts, RetentionPeriods, RetentionSettings } from "./types.ts";
import { readJsonFile, withFileLock, writeJsonFile } from "../files/json-file.server.ts";

/**
 * How long config backup copies and audit log entries are kept, on this server and on storage.
 * All four are off (kept forever) unless someone sets a period, in every edition. Old ones are
 * removed every 6 hours and right after the periods are saved.
 *
 * - The newest copy of each device is always kept, however old, so a device that has not been
 *   backed up for a while never loses its last config. The copies-per-device limit in Config
 *   backups still applies on top.
 * - With Remote, this server's period does not apply: what is here is waiting to be sent,
 *   and must not be removed before storage has it, however long storage is out.
 * - Storage periods apply while the data is kept there ("both" or Remote) and the license
 *   allows storage; without it, PortBee leaves storage alone.
 */
const file = () => path.join(process.cwd(), "data", "retention.json");
const DAY = 86_400_000;
export const MAX_DAYS = 3650;
const PERIODS = ["backupDays", "auditDays", "storageBackupDays", "storageAuditDays"] as const;

export async function loadRetention(): Promise<RetentionSettings> {
  // Nothing saved yet: keep everything. A file that can't be read throws, so a save never replaces it.
  const raw = await readJsonFile<Partial<RetentionSettings>>(file(), () => ({}));
  const out = { lastRun: raw.lastRun ?? null } as RetentionSettings;
  for (const name of PERIODS) out[name] = validDays(raw[name]) ? (raw[name] as number) : null;
  if (out.lastRun)
    out.lastRun = {
      ...out.lastRun,
      storageBackups: out.lastRun.storageBackups ?? 0,
      storageAudit: out.lastRun.storageAudit ?? 0,
    };
  return out;
}

function validDays(days: unknown): days is number {
  return typeof days === "number" && Number.isInteger(days) && days >= 1 && days <= MAX_DAYS;
}

function checkDays(days: number | null, what: string): number | null {
  if (days === null || validDays(days)) return days;
  throw new Error(`Keep ${what} for 1 to ${MAX_DAYS} days, or forever.`);
}

/** Changes the saved settings, with no other change to the file in between (C-1, C-2). */
function update(change: (settings: RetentionSettings) => RetentionSettings): Promise<void> {
  return withFileLock(file(), async () => {
    await writeJsonFile(file(), change(await loadRetention()), { mode: 0o644 });
  });
}

/** Removes (or with dryRun, counts) backup copies here taken before `cutoff`, never a device's newest. */
export async function pruneBackups(cutoff: Date, dryRun = false): Promise<number> {
  let removed = 0;
  for (const [ip, ids] of await allCopies(true)) {
    // Oldest first; the last is the newest and always stays.
    for (const id of ids.slice(0, -1)) {
      const meta = await readCopyMeta(ip, id);
      const at = Date.parse(meta?.at ?? "");
      if (Number.isNaN(at) || at >= cutoff.getTime()) continue;
      removed += 1;
      if (!dryRun) await deleteCopy(ip, id, "here");
    }
  }
  return removed;
}

/** A run folder's name ("2026-11-03_08-32-05") as the time it was taken (server time). */
function runTime(id: string): number {
  const m = id.match(/^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : Number.NaN;
}

/** Whether storage may be cleaned now, and how backups and the audit log are kept. */
async function storagePlan() {
  const { modeOf, storageLicensed } = await import("../storage/settings.server.ts");
  return {
    backups: await modeOf("backups"),
    audit: await modeOf("audit"),
    licensed: await storageLicensed(),
  };
}

/** Backup copies on storage taken before `cutoff`, never a device's newest there. */
export async function pruneStorageBackups(cutoff: Date, dryRun = false): Promise<number> {
  const plan = await storagePlan();
  if (plan.backups === "local" || !plan.licensed) return 0;
  const { BACKUPS, forgetListing, remoteDelete, storageFor } =
    await import("../storage/files.server.ts");
  const backend = await storageFor("backups");
  if (!backend) return 0;
  const byDevice = new Map<string, { id: string; name: string }[]>();
  for (const key of await backend.list(BACKUPS)) {
    const m = key.slice(BACKUPS.length).match(/^config\/([^/]+)\/([^/]+)\.txt$/);
    if (!m) continue;
    const ip = m[2].slice(m[2].lastIndexOf("_") + 1);
    byDevice.set(ip, [...(byDevice.get(ip) ?? []), { id: m[1], name: m[2] }]);
  }
  let removed = 0;
  for (const copies of byDevice.values()) {
    copies.sort((a, b) => a.id.localeCompare(b.id));
    for (const copy of copies.slice(0, -1)) {
      const at = runTime(copy.id);
      if (Number.isNaN(at) || at >= cutoff.getTime()) continue;
      removed += 1;
      if (dryRun) continue;
      await remoteDelete(`${BACKUPS}config/${copy.id}/${copy.name}.txt`);
      await remoteDelete(`${BACKUPS}config/${copy.id}/.meta/${copy.name}.json`);
    }
  }
  forgetListing();
  return removed;
}

/** Audit chunks on storage whose newest entry is before `cutoff`. Counts entries when dryRun. */
export async function pruneStorageAudit(cutoff: Date, dryRun = false): Promise<number> {
  const plan = await storagePlan();
  if (plan.audit === "local" || !plan.licensed) return 0;
  const { AUDIT, forgetListing, remoteDelete, remoteRead, storageFor } =
    await import("../storage/files.server.ts");
  const { chunkLast } = await import("../storage/sync.server.ts");
  const backend = await storageFor("audit");
  if (!backend) return 0;
  let removed = 0;
  for (const key of await backend.list(AUDIT)) {
    const last = chunkLast(key);
    if (!last || Date.parse(last) >= cutoff.getTime()) continue;
    const data = await remoteRead(key);
    removed += data ? data.toString("utf8").split("\n").filter(Boolean).length : 0;
    if (!dryRun) await remoteDelete(key);
  }
  forgetListing();
  return removed;
}

const before = (days: number | null, now: Date) =>
  days === null ? null : new Date(now.getTime() - days * DAY);

async function apply(
  periods: RetentionPeriods,
  now: Date,
  dryRun: boolean,
): Promise<RetentionCounts> {
  const plan = await storagePlan();
  const backupsCut = before(periods.backupDays, now);
  const auditCut = before(periods.auditDays, now);
  const storageBackupsCut = before(periods.storageBackupDays, now);
  const storageAuditCut = before(periods.storageAuditDays, now);
  return {
    // With Remote, what is here is waiting to be sent: never removed by age.
    backups: backupsCut && plan.backups !== "remote" ? await pruneBackups(backupsCut, dryRun) : 0,
    audit: auditCut && plan.audit !== "remote" ? await pruneAudit(auditCut, dryRun) : 0,
    storageBackups: storageBackupsCut ? await pruneStorageBackups(storageBackupsCut, dryRun) : 0,
    storageAudit: storageAuditCut ? await pruneStorageAudit(storageAuditCut, dryRun) : 0,
  };
}

/** What the given periods would remove now. */
export async function previewRetention(
  periods: RetentionPeriods,
  now = new Date(),
): Promise<RetentionCounts> {
  return apply(periods, now, true);
}

function describe(counts: RetentionCounts, periods: RetentionPeriods): string {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  return [
    counts.backups
      ? `${plural(counts.backups, "config backup copy", "config backup copies")} older than ${periods.backupDays} days here`
      : "",
    counts.audit
      ? `${plural(counts.audit, "audit entry", "audit entries")} older than ${periods.auditDays} days here`
      : "",
    counts.storageBackups
      ? `${plural(counts.storageBackups, "config backup copy", "config backup copies")} older than ${periods.storageBackupDays} days on storage`
      : "",
    counts.storageAudit
      ? `${plural(counts.storageAudit, "audit entry", "audit entries")} older than ${periods.storageAuditDays} days on storage`
      : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/** Removes what is past its period. The removal is recorded in the audit log when anything went. */
export async function runRetention(now = new Date()): Promise<RetentionCounts> {
  const settings = await loadRetention();
  const counts = await apply(settings, now, false);
  await update((current) => ({ ...current, lastRun: { at: now.toISOString(), ...counts } }));
  if (counts.backups || counts.audit || counts.storageBackups || counts.storageAudit) {
    const { audit } = await import("../audit/log.server.ts");
    await audit("retention.run", `Deleted ${describe(counts, settings)}`, {
      user: null,
      address: null,
    });
  }
  return counts;
}

/** Saves the periods and applies them at once. */
export async function saveRetention(
  input: RetentionPeriods,
): Promise<{ settings: RetentionSettings; removed: RetentionCounts }> {
  const next = {
    backupDays: checkDays(input.backupDays, "config backups"),
    auditDays: checkDays(input.auditDays, "audit entries"),
    storageBackupDays: checkDays(input.storageBackupDays, "config backups on storage"),
    storageAuditDays: checkDays(input.storageAuditDays, "audit entries on storage"),
  };
  await update((current) => ({ ...current, ...next }));
  const removed = await runRetention();
  return { settings: await loadRetention(), removed };
}

let timer: ReturnType<typeof setInterval> | null = null;

/** Applies the periods a minute after start and then every 6 hours. Nothing happens while all are off. */
export function ensureRetention() {
  const shared = globalThis as { __portbeeRetention?: boolean };
  if (timer || shared.__portbeeRetention) return;
  shared.__portbeeRetention = true;
  const run = async () => {
    try {
      const settings = await loadRetention();
      if (PERIODS.some((name) => settings[name] !== null)) await runRetention();
    } catch (err) {
      console.error("[retention] clean-up failed:", err instanceof Error ? err.message : err);
    }
  };
  timer = setInterval(() => void run(), 6 * 3600_000);
  timer.unref?.();
  setTimeout(() => void run(), 60_000).unref?.();
}
