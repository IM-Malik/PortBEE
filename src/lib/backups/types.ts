import { vendorProfile, type VendorId } from "../vendors/catalog.ts";

/** Backup commands per vendor. */
export type CommandSet = Record<VendorId, string[]>;

/** Cisco's standard commands (the vendor profiles hold every vendor's). */
export const DEFAULT_COMMANDS = vendorProfile("cisco").backup.defaultCommands;

export type Schedule = {
  enabled: boolean;
  frequency: "daily" | "weekly";
  /** "HH:MM", server local time. */
  time: string;
  /** 0 = Sunday … 6 = Saturday, for weekly. */
  weekday: number;
};

export type BackupSettings = {
  /** The commands for each vendor. */
  commands: CommandSet;
  /** Copies kept per device. */
  keep: number;
  /** Devices backed up at the same time (1, 3, 5 or 10; default 5). */
  atOnce: number;
  /** Where config copies are encrypted: off, here (this server), storage, or both. */
  encrypt: "off" | "here" | "storage" | "both";
  /** The short id of the key new copies are encrypted with; null before there is one. */
  keyId: string | null;
  /** Username of the saved backup account, or null. The password is never sent to the browser. */
  accountUser: string | null;
  /** Usernames of accounts saved for one vendor only (used instead of the main account). */
  vendorAccounts: Partial<Record<VendorId, string>>;
};

/** A device of the inventory, as Config Backups lists it. */
export type BackupDevice = {
  name: string;
  ip: string;
  vendor: VendorId;
  /** Its group's path, like "Building A / Floor 1"; "" for none. */
  group: string;
};

export type SwitchStatus = {
  ip: string;
  name: string;
  vendor: VendorId;
  versions: number;
  /** Time of the newest saved version. */
  lastSaved: string | null;
  /** Last time the switch was checked, whether or not its config had changed. */
  lastChecked: string | null;
  lastOk: boolean | null;
  lastError: string | null;
};

export type VersionInfo = {
  /** The run folder it is in: the date and time the backup run started, like 2026-11-03_08-32-05. */
  id: string;
  at: string;
  /** Only on copies from before run folders: when an unchanged config refreshed this copy. */
  refreshedAt: string | null;
  /** The config differs from the copy before (true), is the same (false), or is not known (older copies). */
  changed: boolean | null;
  by: string | null;
  how: "manual" | "scheduled";
  commands: string[];
  bytes: number;
  /** Older backups have none: they were all Cisco. */
  vendor: VendorId;
};

export type RunResult = {
  ip: string;
  name: string;
  vendor: VendorId;
  ok: boolean;
  error: string | null;
  /** true: the config changed and a new version was saved. false: same config, newest copy refreshed. */
  changed: boolean;
  /** Copy to the external server (Pro), when that is set up. */
};

/** One line of a backup run's log, shown live on the page. */
export type RunLogLine = {
  at: string;
  level: "info" | "ok" | "warn" | "error";
  /** The device the line is about; null for the run itself. */
  device: string | null;
  text: string;
};

/** Where a backup run stands, for the progress bar and the log. */
export type RunSnapshot = {
  id: string;
  /** "manual": your own login. "account": the saved backup account. "scheduled": the schedule. */
  kind: "manual" | "account" | "scheduled";
  /** The backup job's name, when a saved job runs. */
  label?: string | null;
  by: string | null;
  startedAt: string;
  finishedAt: string | null;
  state: "running" | "done" | "failed" | "cancelled";
  /** Devices finished, with a fraction for the one in progress (2.5 of 4). */
  done: number;
  total: number;
  /** The device being backed up now. */
  current: string | null;
  /** Log lines from the `from` index asked for, and the index the next request starts at. */
  log: RunLogLine[];
  next: number;
  /** Set once the run is over. */
  results: RunResult[] | null;
  /** Why the whole run stopped, when it could not start or broke off. */
  error: string | null;
};

export type DiffLine = { kind: "same" | "add" | "del"; text: string };

/**
 * A saved backup job: a set of devices backed up together, by a click (manual) or on a schedule.
 * Jobs need a Pro or Enterprise license; "Back up now" with ticked devices is free.
 */
export type BackupJob = {
  id: string;
  name: string;
  kind: "manual" | "scheduled";
  /** "all": every device in the list, including ones added later. Otherwise device IPs. */
  devices: "all" | string[];
  /**
   * "account": the default backup account saved in Settings. "own": this job's own login, typed when
   * the job was made. "ask" (manual jobs only): the login of whoever clicks.
   */
  login: JobLogin;
  /** login "own": the username, and the password encrypted. The password never leaves the server. */
  ownLogin?: { username: string; password: string } | null;
  /** null: the default commands from Settings, per vendor. Otherwise this job's own (vendors left out use the default). */
  commands?: Partial<Record<VendorId, string[]>> | null;
  /** Scheduled jobs only; `enabled` is the job's on/off switch. */
  schedule: Schedule | null;
  /** When the schedule last started this job (counts from when it was turned on). */
  lastScheduledRun: string | null;
  lastRun: { at: string; state: RunSnapshot["state"]; ok: number; total: number } | null;
  createdBy: string | null;
  updated: string;
};

export type JobLogin = "account" | "own" | "ask";

/** A job as the browser sees it: its own login without the password. */
export type BackupJobView = Omit<BackupJob, "ownLogin"> & {
  ownLogin: { username: string } | null;
  /** A button for this job already exists in Buttons. */
  hasButton: boolean;
  /** When the schedule runs it next, if it is on. */
  nextRun: string | null;
  /** Why the license stops this job from running, or null. */
  locked: string | null;
};

export type BackupJobsView = {
  jobs: BackupJobView[];
  /** Most jobs the license allows (0 on Community). null: unlimited. */
  limit: number | null;
  limitName: string;
  /** The license ended (or its maintenance window did not cover this version): jobs show as paused. */
  licenseEnded: boolean;
  /** Whether any shared device login is saved (Devices page), which jobs not asking use. */
  hasAccount: boolean;
};

export type BackupJobInput = {
  id?: string;
  name: string;
  kind: "manual" | "scheduled";
  devices: "all" | string[];
  login: JobLogin;
  /** login "own": an empty password keeps the one saved before. */
  ownLogin?: { username: string; password: string } | null;
  commands?: Partial<Record<VendorId, string[]>> | null;
  schedule: Schedule | null;
};

/** Where backups are kept besides this server, from Settings → Data storage (the one place for it). */
export type BackupsStorage = {
  /** The storage in plain words ("SFTP server nas.local:/srv/portbee"), or null when none is set up. */
  place: string | null;
  /** Its test passed. */
  verified: boolean;
  /** Local only, Local + Remote, or Remote. */
  mode: "local" | "both" | "remote";
  /** The license allows keeping data on storage. */
  licensed: boolean;
  /** How many storages are saved (backups may use none of them). */
  count: number;
};
