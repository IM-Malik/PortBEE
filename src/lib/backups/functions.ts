import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { VENDOR_IDS } from "../vendors/catalog.ts";
import type {
  BackupDevice,
  BackupJob,
  BackupJobsView,
  BackupSettings,
  BackupsStorage,
  DiffLine,
  RunResult,
  RunSnapshot,
  SwitchStatus,
  VersionInfo,
} from "./types";
import type { RunReporter } from "./run.server";

// Everyone can look at backups. Admins run them and change settings.
// The schedule, the saved account and editing the commands are Pro features.

const ipSchema = z.string().trim().min(1).max(64);
// A run folder name: the date and time the backup run started.
const idSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(?:_\d+)?$/);

async function startScheduler() {
  const { ensureScheduler } = await import("./scheduler.server");
  ensureScheduler();
  // An old "Copy to a server" setup moves to Settings → Data storage, once.
  const { moveRemoteCopyToStorage } = await import("./remote.server");
  await moveRemoteCopyToStorage().catch((err: unknown) =>
    console.error("[backups] could not move Copy to a server to Data storage:", err),
  );
}

/** Where backups are kept besides this server: Settings → Data storage. */
async function backupsStorage(): Promise<BackupsStorage> {
  const { loadStorage } = await import("../storage/settings.server");
  const { describePlace } = await import("../storage/types");
  const view = await loadStorage();
  const place = view.places.find((item) => item.id === view.backupsPlace) ?? null;
  return {
    place: place ? describePlace(place.target) : null,
    verified: Boolean(place?.verified),
    mode: view.backups,
    licensed: view.licensed,
    count: view.places.length,
  };
}

export const getBackups = createServerFn({ method: "GET" }).handler(
  async (): Promise<{
    switches: SwitchStatus[];
    devices: BackupDevice[];
    limit: number | null;
    settings: BackupSettings;
    /** Where backups are kept besides this server (Settings → Data storage), for the Backup settings tab. */
    storage: BackupsStorage;
  }> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("backups", "view");
    await startScheduler();
    const { overview } = await import("./store.server");
    const { loadSettings } = await import("./settings.server");
    const settings = await loadSettings();
    const { listBackupDevices } = await import("./devices.server");
    const { currentLimits } = await import("../license/store.server");
    return {
      switches: await overview(),
      devices: await listBackupDevices(),
      limit: (await currentLimits()).switches,
      settings,
      storage: await backupsStorage(),
    };
  },
);

/**
 * Starts a backup now and returns at once with the run's id. Each device is signed into with its
 * device login (Devices page), or with a login typed in the bar for this run. The page then
 * follows it with getBackupRun. Mistakes that stop it from starting are reported right away.
 */
export const backupNow = createServerFn({ method: "POST" })
  .validator(
    z.object({
      switches: z.array(z.string().trim().min(1).max(120)).min(1).max(200),
      username: z.string().max(80).optional(),
      password: z.string().max(200).optional(),
    }),
  )
  .handler(async ({ data }): Promise<RunSnapshot> => {
    const { requireArea, clientAddress } = await import("../gate/session.server");
    const me = await requireArea("backups", "use");
    const { onlyBackupDevices } = await import("./devices.server");
    const { loadSettings } = await import("./settings.server");
    const settings = await loadSettings();
    const lines = await onlyBackupDevices(data.switches);
    const { loginsForRun } = await import("../devices/logins.server");
    const loginOf = await loginsForRun(me, data);
    const typedAs =
      data.username?.trim() && data.password ? `as ${data.username.trim()}` : "with device logins";
    // The run outlives this request, so the audit entry is told who started it.
    const who = { user: me, address: await clientAddress() };
    return start("manual", me, async (report, signal) => {
      const { runBackups } = await import("./run.server");
      const results: RunResult[] = await runBackups(
        lines,
        (ip) => loginOf(ip),
        settings.commands,
        settings.keep,
        "manual",
        me,
        signal,
        report,
        settings.atOnce,
      );
      const { audit } = await import("../audit/log.server");
      await audit(
        "backup.run",
        `manual: ${results.map((row) => `${row.name} ${row.ok ? (row.changed ? "saved" : "unchanged") : "failed"}`).join(", ")} (${typedAs})`,
        who,
      );
      return results;
    });
  });

async function start(
  kind: RunSnapshot["kind"],
  by: string,
  work: (report: RunReporter, signal: AbortSignal) => Promise<RunResult[]>,
  label: string | null = null,
): Promise<RunSnapshot> {
  const { jobSnapshot, runningJob, startJob } = await import("./jobs.server");
  const busy = runningJob();
  if (busy) {
    const who = busy.kind === "scheduled" ? "the schedule" : (busy.by ?? "someone");
    throw new Error(
      `A backup started by ${who} is still running. Wait for it to finish, or cancel it.`,
    );
  }
  return jobSnapshot(startJob(kind, by, work, label).id)!;
}

/** A run's progress and its log lines from index `from` on. */
export const getBackupRun = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().uuid(), from: z.number().int().min(0).default(0) }))
  .handler(async ({ data }): Promise<RunSnapshot | null> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("backups", "view");
    const { jobSnapshot } = await import("./jobs.server");
    return jobSnapshot(data.id, data.from);
  });

/** The newest run (running or finished in the last hour), so a reloaded page shows it again. */
export const getLatestBackupRun = createServerFn({ method: "GET" }).handler(
  async (): Promise<RunSnapshot | null> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("backups", "view");
    const { latestJob } = await import("./jobs.server");
    return latestJob();
  },
);

export const cancelBackupRun = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().uuid() }))
  .handler(async ({ data }): Promise<boolean> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("backups", "use");
    const { cancelJob } = await import("./jobs.server");
    const cancelled = cancelJob(data.id);
    if (cancelled) {
      const { audit } = await import("../audit/log.server");
      await audit("backup.cancel");
    }
    return cancelled;
  });

export const getVersions = createServerFn({ method: "POST" })
  .validator(z.object({ ip: ipSchema }))
  .handler(async ({ data }): Promise<VersionInfo[]> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("backups", "view");
    const { versions } = await import("./store.server");
    return versions(data.ip);
  });

export const getVersion = createServerFn({ method: "POST" })
  .validator(z.object({ ip: ipSchema, id: idSchema }))
  .handler(async ({ data }): Promise<string> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("backups", "view");
    const { readVersion } = await import("./store.server");
    return readVersion(data.ip, data.id);
  });

export const compareVersions = createServerFn({ method: "POST" })
  .validator(z.object({ ip: ipSchema, older: idSchema, newer: idSchema }))
  .handler(async ({ data }): Promise<DiffLine[]> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("backups", "view");
    const { compare } = await import("./store.server");
    return compare(data.ip, data.older, data.newer);
  });

export const removeVersion = createServerFn({ method: "POST" })
  .validator(z.object({ ip: ipSchema, id: idSchema }))
  .handler(async ({ data }): Promise<VersionInfo[]> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("backups", "manage");
    const { deleteVersion, versions } = await import("./store.server");
    await deleteVersion(data.ip, data.id);
    const { audit } = await import("../audit/log.server");
    await audit("backup.delete", `${data.ip} ${data.id}`);
    return versions(data.ip);
  });

export const setBackupCommands = createServerFn({ method: "POST" })
  .validator(
    z.object({
      vendor: z.enum(VENDOR_IDS),
      commands: z.array(z.string().max(200)).max(40),
      reset: z.boolean().default(false),
    }),
  )
  .handler(async ({ data }): Promise<BackupSettings> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("backups", "manage");
    const { requireFeature } = await import("../license/store.server");
    const { FEATURES } = await import("../edition");
    await requireFeature(FEATURES.backupCommands, "Changing the backup commands");
    const { resetCommands, saveCommands } = await import("./settings.server");
    const settings = data.reset
      ? await resetCommands(data.vendor)
      : await saveCommands(data.vendor, data.commands);
    const { audit } = await import("../audit/log.server");
    await audit(
      "backup.commands",
      `${data.vendor}: ${data.reset ? "reset to the standard commands" : settings.commands[data.vendor].join("; ")}`,
    );
    return settings;
  });

export const setBackupKeep = createServerFn({ method: "POST" })
  .validator(z.object({ keep: z.number().int().min(1).max(365) }))
  .handler(async ({ data }): Promise<BackupSettings> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("backups", "manage");
    const { saveKeep } = await import("./settings.server");
    const settings = await saveKeep(data.keep);
    const { audit } = await import("../audit/log.server");
    await audit("backup.settings", `keep ${data.keep} copies per device`);
    return settings;
  });

/** How many devices a backup run backs up at the same time (1, 3, 5 or 10). */
export const setBackupAtOnce = createServerFn({ method: "POST" })
  .validator(
    z.object({ atOnce: z.union([z.literal(1), z.literal(3), z.literal(5), z.literal(10)]) }),
  )
  .handler(async ({ data }): Promise<BackupSettings> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("backups", "manage");
    const { saveAtOnce } = await import("./settings.server");
    const settings = await saveAtOnce(data.atOnce);
    const { audit } = await import("../audit/log.server");
    await audit(
      "backup.settings",
      `back up ${data.atOnce} ${data.atOnce === 1 ? "device" : "devices"} at once`,
    );
    return settings;
  });

/** Where config copies are encrypted (S-18): off, here, on storage, or both. */
export const setBackupEncrypt = createServerFn({ method: "POST" })
  .validator(z.object({ encrypt: z.enum(["off", "here", "storage", "both"]) }))
  .handler(async ({ data }): Promise<BackupSettings> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("backups", "manage");
    const { saveEncrypt } = await import("./settings.server");
    const settings = await saveEncrypt(data.encrypt);
    const { audit } = await import("../audit/log.server");
    const said = {
      off: "not encrypted",
      here: "encrypted on this server only",
      storage: "encrypted on storage only",
      both: "encrypted on this server and on storage",
    }[data.encrypt];
    await audit("backup.encryption", `config backups ${said}`);
    return settings;
  });

/**
 * The backup key, for the owner to keep somewhere safe, away from this server. Made now if there
 * is none yet. Owner only: it opens every encrypted copy, here and on storage.
 */
export const exportBackupKey = createServerFn({ method: "POST" }).handler(
  async (): Promise<{ id: string; text: string }> => {
    const { requireOwner } = await import("../gate/session.server");
    await requireOwner("download the backup key");
    const { exportKey } = await import("./encryption.server");
    const key = await exportKey();
    const { audit } = await import("../audit/log.server");
    await audit("backup.key", `downloaded the backup key (${key.id})`);
    return key;
  },
);

/** Adds a backup key (on a rebuilt server, say) and makes it the one new copies use. Owner only. */
export const importBackupKey = createServerFn({ method: "POST" })
  .validator(z.object({ key: z.string().max(200) }))
  .handler(async ({ data }): Promise<BackupSettings> => {
    const { requireOwner } = await import("../gate/session.server");
    await requireOwner("import a backup key");
    const { importKey } = await import("./encryption.server");
    const id = await importKey(data.key);
    const { audit } = await import("../audit/log.server");
    await audit("backup.key", `imported a backup key (${id}); new copies use it`);
    const { loadSettings } = await import("./settings.server");
    return loadSettings();
  });

// ---- Saved backup jobs (Pro): manual and scheduled ------------------------------------------

async function jobsView(): Promise<BackupJobsView> {
  const { loadJobs, jobLockReason, publicJob } = await import("./saved-jobs.server");
  const { nextSlot } = await import("./scheduler.server");
  const { currentLimits, getLicenseStatus } = await import("../license/store.server");
  const { readLogins } = await import("../devices/logins.server");
  const { loadButtons } = await import("../buttons/store.server");
  const limits = await currentLimits();
  const jobs = await loadJobs();
  const withButton = new Set(
    (await loadButtons()).map((button) => button.backupJobId).filter(Boolean),
  );
  return {
    jobs: jobs.map((job) => ({
      ...publicJob(job),
      hasButton: withButton.has(job.id),
      nextRun: job.schedule?.enabled ? nextSlot(job.schedule, new Date()).toISOString() : null,
      locked: jobLockReason(jobs, job.id, limits),
    })),
    limit: limits.backupJobs,
    limitName: limits.name,
    licenseEnded: (await getLicenseStatus()).state === "expired",
    hasAccount: (await readLogins()).shared.length > 0,
  };
}

export const getBackupJobs = createServerFn({ method: "GET" }).handler(
  async (): Promise<BackupJobsView> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("backups", "view");
    await startScheduler();
    return jobsView();
  },
);

const scheduleSchema = z.object({
  enabled: z.boolean(),
  frequency: z.enum(["daily", "weekly"]),
  time: z.string().max(5),
  weekday: z.number().int().min(0).max(6),
});

export const saveBackupJob = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: z.string().uuid().optional(),
      name: z.string().max(80),
      kind: z.enum(["manual", "scheduled"]),
      devices: z.union([z.literal("all"), z.array(ipSchema).max(5000)]),
      login: z.enum(["account", "own", "ask"]),
      ownLogin: z
        .object({ username: z.string().max(80), password: z.string().max(200) })
        .nullable()
        .optional(),
      commands: z
        .partialRecord(z.enum(VENDOR_IDS), z.array(z.string().max(200)).max(50))
        .nullable()
        .optional(),
      schedule: scheduleSchema.nullable(),
    }),
  )
  .handler(async ({ data }): Promise<BackupJobsView> => {
    const { requireArea } = await import("../gate/session.server");
    const me = await requireArea("backups", "manage");
    const { saveJob } = await import("./saved-jobs.server");
    const { currentLimits } = await import("../license/store.server");
    const job = await saveJob(data, await currentLimits(), me);
    await startScheduler();
    const { audit } = await import("../audit/log.server");
    await audit(data.id ? "backup.job.edit" : "backup.job.create", describeJob(job));
    return jobsView();
  });

export const setBackupJobEnabled = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().uuid(), enabled: z.boolean() }))
  .handler(async ({ data }): Promise<BackupJobsView> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("backups", "manage");
    const { setJobEnabled } = await import("./saved-jobs.server");
    const { currentLimits } = await import("../license/store.server");
    const job = await setJobEnabled(data.id, data.enabled, await currentLimits());
    await startScheduler();
    const { audit } = await import("../audit/log.server");
    await audit("backup.job.edit", `${job.name}: schedule ${data.enabled ? "on" : "off"}`);
    return jobsView();
  });

export const deleteBackupJob = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().uuid() }))
  .handler(async ({ data }): Promise<BackupJobsView> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("backups", "manage");
    const { deleteJob } = await import("./saved-jobs.server");
    const gone = await deleteJob(data.id);
    if (gone) {
      // Buttons made for this job in Buttons go with it.
      const { deleteJobButtons } = await import("../buttons/store.server");
      const buttons = await deleteJobButtons(gone.id);
      const { audit } = await import("../audit/log.server");
      await audit(
        "backup.job.delete",
        `${gone.name}${buttons.length ? `; its buttons were deleted too: ${buttons.join(", ")}` : ""}`,
      );
    }
    return jobsView();
  });

/**
 * Runs a saved job now. A job that asks for a login gets the clicker's: typed now, or, from the
 * job's button, the one the clicker saved on that button (`remember` saves a typed one there).
 */
export const runBackupJob = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: z.string().uuid(),
      username: z.string().max(80).optional(),
      password: z.string().max(200).optional(),
      buttonId: z.string().uuid().optional(),
      remember: z.boolean().optional(),
    }),
  )
  .handler(async ({ data }): Promise<RunSnapshot> => {
    const { requireArea, clientAddress } = await import("../gate/session.server");
    const me = await requireArea("backups", "use");
    const { loadJobs, jobLockReason, runJob } = await import("./saved-jobs.server");
    const { currentLimits } = await import("../license/store.server");
    const jobs = await loadJobs();
    const job = jobs.find((item) => item.id === data.id);
    if (!job) throw new Error("That backup job was deleted. Reload the page.");
    const locked = jobLockReason(jobs, job.id, await currentLimits());
    if (locked) throw new Error(locked);
    // A job that asks uses the clicker's login: typed now, or their device logins (their own first).
    let login: { username: string; password: string } | null = null;
    if (job.login === "ask") {
      const typed =
        data.username?.trim() && data.password
          ? { username: data.username.trim(), password: data.password }
          : null;
      login = typed;
    }
    const who = { user: me, address: await clientAddress() };
    return start(
      "manual",
      me,
      (report, signal) => runJob(job, login, me, "manual", report, signal, who, me),
      job.name,
    );
  });

function describeJob(job: BackupJob): string {
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const devices = job.devices === "all" ? "every device" : `${job.devices.length} devices`;
  const when = job.schedule
    ? `, ${job.schedule.frequency === "daily" ? "daily" : `every ${days[job.schedule.weekday]}`} at ${job.schedule.time}, ${job.schedule.enabled ? "on" : "off"}`
    : "";
  const login = `, login: ${job.login === "account" ? "device logins" : job.login === "own" ? `own (${job.ownLogin?.username ?? ""})` : "the clicker's"}`;
  const commands = job.commands
    ? `, own commands for ${Object.keys(job.commands).join(", ")}`
    : ", default commands";
  return `${job.name} (${job.kind}): ${devices}${when}${login}${commands}`;
}

// ---- Config Backups' device list -------------------------------------------------------------
