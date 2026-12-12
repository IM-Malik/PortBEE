/**
 * Buttons: a named set of commands that runs on chosen devices over SSH when clicked.
 * Commands are typed into the device exactly as written, so it works with anything that has SSH
 * and a command line (switches, firewalls, controllers, servers).
 */
import type { NoAccessMode } from "./access.ts";

/** A device a button runs on: picked from the device list, or typed in. */
export type ButtonDevice = { name: string; ip: string };

export type ButtonLogin =
  /** Saved with the button (the password is stored encrypted and never sent back to the page). */
  | { mode: "saved"; username: string }
  /**
   * Each person uses their own login: typed the first time they run it and saved for them only
   * (encrypted, per button), so later clicks just run.
   */
  | { mode: "ask" };

/** A button as the page sees it. */
export type Button = {
  id: string;
  name: string;
  devices: ButtonDevice[];
  /** One command per line, run in order on each device. */
  commands: string[];
  login: ButtonLogin;
  /**
   * Advanced settings: how long each command may take, in seconds (a long "show tech-support", say).
   * None: the standard COMMAND_WAIT_STANDARD.
   */
  commandWait?: number | null;
  /**
   * An optional note from whoever made or changed the button ("Tell the help desk first"), shown
   * next to "Run these?" every time someone runs it.
   */
  note?: string | null;
  /**
   * A button made from a Config Backups job: clicking it runs that job (a real backup, saved and
   * shown in Browse backups) instead of commands. Its devices and login are the job's.
   */
  backupJobId?: string | null;
  /**
   * Who can run it (Pro and Enterprise): "viewer" (Read-only) or custom role ids. Empty or none:
   * everyone Settings → Roles lets press buttons. Owner and Admin always can (see access.ts).
   */
  roles?: string[];
  /** That job, as it is now (null if it was deleted). */
  backupJob?: {
    name: string;
    devices: "all" | number;
    login: "account" | "own" | "ask";
    lastRun: { at: string; ok: number; total: number; state: string } | null;
    locked: string | null;
  } | null;
  createdBy: string | null;
  updated: string;
  /** With a login of one's own: the username the signed-in person saved for this button, or null. */
  myLogin?: string | null;
  /** The newest run, for the card. */
  lastRun: ButtonRunSummary | null;
  /** Its place in the saved order (the license counts in it), even when some buttons are hidden. */
  position?: number;
  /** Whether the signed-in person may run it (Settings → Roles and the button's roles agree). */
  canRun?: boolean;
  /**
   * "limited": the person isn't one of the roles that can run it, so the page gets only its name
   * and who can run it (shown greyed out). Its devices, commands, note and runs are left out.
   */
  access?: "full" | "limited";
  /** Names of the roles on its list, for "Admin and NetOps can run this". Empty: everyone. */
  runners?: string[];
};

/** A role a button can be limited to, for the picker. */
export type ButtonRoleChoice = {
  id: string;
  name: string;
  /** False when Settings → Roles doesn't let this role press buttons, so picking it does nothing. */
  canUse: boolean;
};

export type ButtonRunSummary = {
  id: string;
  by: string | null;
  startedAt: string;
  finishedAt: string | null;
  state: "running" | "done" | "failed" | "cancelled";
  /** Devices that finished without an error, and how many there were. */
  ok: number;
  total: number;
  /** Devices that ran but printed an error for a command ("% Invalid input", "Command fail", …). */
  flagged?: number;
};

/** One device's part of a run. */
export type ButtonDeviceResult = {
  name: string;
  ip: string;
  ok: boolean;
  error: string | null;
  /** What the device printed, as a terminal would show it. */
  output: string;
  /** Lines where the device said a command failed. The commands still ran; these need a look. */
  problems?: string[];
};

export type ButtonLogLine = {
  at: string;
  level: "info" | "ok" | "warn" | "error";
  device: string | null;
  text: string;
};

/** A run as the page follows it, live or from the history. */
export type ButtonRun = ButtonRunSummary & {
  buttonId: string;
  buttonName: string;
  /** Devices finished, with a fraction for the one in progress. */
  done: number;
  current: string | null;
  log: ButtonLogLine[];
  /** Index the next request for new log lines starts at. */
  next: number;
  results: ButtonDeviceResult[];
};

export type ButtonsView = {
  buttons: Button[];
  /** Most buttons, and devices per button, the license allows. null: unlimited. */
  limit: number | null;
  deviceLimit: number | null;
  limitName: string;
  /** Buttons someone may not run: greyed out (the standard) or hidden. Set by admins, for everyone. */
  noAccess: NoAccessMode;
  /** True when the license allows limiting buttons to roles (Pro and Enterprise). */
  rolesOn: boolean;
  /** The roles a button can be limited to; only sent to people who manage buttons. */
  roleChoices: ButtonRoleChoice[];
};

/** What the page sends to make or change a button. */
export type ButtonInput = {
  id?: string;
  name: string;
  devices: ButtonDevice[];
  commands: string[];
  commandWait?: number | null;
  note?: string | null;
  /** Who can run it: role ids ("viewer" or custom). Empty: everyone Settings → Roles allows. */
  roles?: string[];
  login:
    | { mode: "saved"; username: string; password: string }
    /** `mine`: the maker's own login, saved for them only (an empty password keeps theirs). */
    | { mode: "ask"; mine?: { username: string; password: string } | null };
};

/** Runs kept per button. */
export const KEEP_RUNS = 20;

/** How long one command may take, in seconds: the standard, and the choices in Advanced settings. */
export const COMMAND_WAIT_STANDARD = 120;
export const COMMAND_WAITS = [30, 60, 120, 300, 600] as const;

/** Longest note on a button, in characters. */
export const MAX_NOTE = 500;
