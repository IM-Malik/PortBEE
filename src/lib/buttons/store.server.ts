import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { open, seal } from "../crypto/secret-box.server.ts";
import {
  buttonDevicesMessage,
  buttonLimitMessage,
  hasRoom,
  isLocked,
  lockedMessage,
} from "../edition.ts";
import type { Limits } from "../license/types.ts";
import { cleanRoles, withoutRoles, type NoAccessMode } from "./access.ts";
import {
  COMMAND_WAIT_STANDARD,
  COMMAND_WAITS,
  MAX_NOTE,
  KEEP_RUNS,
  type Button,
  type ButtonDevice,
  type ButtonInput,
  type ButtonRun,
  type ButtonRunSummary,
} from "./types.ts";

/**
 * Buttons are kept in data/buttons.json; a saved login's password is stored encrypted.
 * Each button's newest runs (with what the devices printed) are in data/button-runs/<id>.json.
 */
const file = () => path.join(process.cwd(), "data", "buttons.json");
const runsDir = () => path.join(process.cwd(), "data", "button-runs");

type StoredLogin = { mode: "saved"; username: string; password: string } | { mode: "ask" };
export type StoredButton = Omit<Button, "lastRun" | "login"> & { login: StoredLogin };

const MAX_COMMANDS = 100;
const MAX_COMMAND_LENGTH = 500;

export async function loadButtons(): Promise<StoredButton[]> {
  try {
    const parsed = JSON.parse(await readFile(file(), "utf8")) as { buttons?: unknown };
    return Array.isArray(parsed.buttons)
      ? (parsed.buttons as StoredButton[]).filter((item) => item && typeof item.id === "string")
      : [];
  } catch {
    return [];
  }
}

export async function buttonCount(): Promise<number> {
  return (await loadButtons()).length;
}

async function write(buttons: StoredButton[]) {
  await mkdir(path.dirname(file()), { recursive: true });
  const temp = `${file()}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify({ buttons }, null, 2), { mode: 0o600 });
  await rename(temp, file());
}

// One change at a time, so two quick saves never overwrite each other.
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => undefined);
  return run;
}

/**
 * Why a button cannot run or be changed with the current license, or null when it can.
 * Buttons past the limit (in saved order) and buttons with more devices than allowed are locked;
 * they stay saved and can still be deleted.
 */
export function lockReason(buttons: StoredButton[], id: string, limits: Limits): string | null {
  const index = buttons.findIndex((item) => item.id === id);
  if (index < 0) return null;
  const button = buttons[index];
  if (isLocked(index, limits.buttons)) return lockedMessage(`"${button.name}"`, limits);
  if (limits.buttonDevices !== null && button.devices.length > limits.buttonDevices) {
    return `"${button.name}" runs on ${button.devices.length} devices. ${buttonDevicesMessage(limits)} Remove some devices, or renew or upgrade the license.`;
  }
  return null;
}

/** The button as the page sees it: no password, with its newest run. */
export async function publicButton(button: StoredButton): Promise<Button> {
  const login =
    button.login.mode === "saved"
      ? { mode: "saved" as const, username: button.login.username }
      : { mode: "ask" as const };
  const runs = await loadRuns(button.id);
  const newest = runs.at(-1);
  return { ...button, login, lastRun: newest ? summary(newest) : null };
}

function summary(run: ButtonRun): ButtonRunSummary {
  return {
    id: run.id,
    by: run.by,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    state: run.state,
    ok: run.ok,
    total: run.total,
    flagged: run.flagged ?? 0,
  };
}

/** Checks and tidies what the page sent. Throws with a message for the person. */
function clean(
  input: ButtonInput,
  limits: Limits,
): Pick<StoredButton, "name" | "devices" | "commands" | "commandWait" | "note" | "roles"> {
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name) throw new Error("Give the button a name.");
  if (name.length > 60) throw new Error("Use 60 characters or fewer.");
  const devices: ButtonDevice[] = [];
  for (const device of input.devices) {
    const ip = device.ip.trim();
    if (!/^[\w.:-]{1,64}$/.test(ip))
      throw new Error(`"${device.ip}" is not an IP address or hostname.`);
    if (devices.some((item) => item.ip === ip)) continue;
    devices.push({ name: device.name.trim().slice(0, 80), ip });
  }
  if (!devices.length) throw new Error("Pick at least one device for the button to run on.");
  if (limits.buttonDevices !== null && devices.length > limits.buttonDevices)
    throw new Error(buttonDevicesMessage(limits));
  const commands = input.commands
    .map((line) => line.replace(/\s+$/, ""))
    .filter((line) => line.trim());
  if (!commands.length) throw new Error("Type at least one command.");
  if (commands.length > MAX_COMMANDS)
    throw new Error(`A button can run up to ${MAX_COMMANDS} commands.`);
  const long = commands.find((line) => line.length > MAX_COMMAND_LENGTH);
  if (long)
    throw new Error(
      `A command is longer than ${MAX_COMMAND_LENGTH} characters: "${long.slice(0, 40)}…"`,
    );
  const wait = input.commandWait ?? null;
  if (wait !== null && !(COMMAND_WAITS as readonly number[]).includes(wait))
    throw new Error("Choose how long each command may take from the list.");
  // Spaces at the ends of lines and blank lines at the ends are dropped; an empty note is none.
  const note = (input.note ?? "")
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
    .trim();
  if (note.length > MAX_NOTE)
    throw new Error(`Keep the note to ${MAX_NOTE} characters or fewer (it has ${note.length}).`);
  return {
    name,
    devices,
    commands,
    commandWait: wait === COMMAND_WAIT_STANDARD ? null : wait,
    note: note || null,
    roles: cleanRoles(input.roles),
  };
}

/** Makes a button that runs a Config Backups job. It counts toward the button limit like any other. */
export function saveJobButton(
  jobId: string,
  name: string,
  limits: Limits,
  by: string,
): Promise<StoredButton> {
  return exclusive(async () => {
    const buttons = await loadButtons();
    if (!hasRoom(limits.buttons, buttons.length)) throw new Error(buttonLimitMessage(limits));
    const clean = name.trim().replace(/\s+/g, " ");
    if (!clean) throw new Error("Give the button a name.");
    if (clean.length > 60) throw new Error("Use 60 characters or fewer.");
    const button: StoredButton = {
      id: randomUUID(),
      name: clean,
      devices: [],
      commands: [],
      login: { mode: "ask" },
      backupJobId: jobId,
      createdBy: by,
      updated: new Date().toISOString(),
    };
    await write([...buttons, button]);
    return button;
  });
}

/** Deletes the buttons made for a backup job (when the job is deleted). Returns their names. */
export function deleteJobButtons(jobId: string): Promise<string[]> {
  return exclusive(async () => {
    const buttons = await loadButtons();
    const gone = buttons.filter((item) => item.backupJobId === jobId);
    if (gone.length) await write(buttons.filter((item) => item.backupJobId !== jobId));
    const { forgetButton } = await import("./my-logins.server.ts");
    for (const button of gone) await forgetButton(button.id);
    return gone.map((item) => item.name);
  });
}

/** Makes a new button, or changes one. A saved password left empty keeps the one already saved. */
export function saveButton(
  input: ButtonInput,
  limits: Limits,
  by: string,
): Promise<{ button: StoredButton; added: boolean }> {
  return exclusive(async () => {
    const buttons = await loadButtons();
    const existing = input.id ? buttons.find((item) => item.id === input.id) : undefined;
    if (input.id && !existing) throw new Error("That button was deleted. Reload the page.");
    if (existing?.backupJobId)
      throw new Error("This button runs a backup job: change the job in Config Backups.");
    if (existing) {
      const locked = lockReason(buttons, existing.id, limits);
      // A button locked only for having too many devices can be fixed by removing some.
      if (locked && isLocked(buttons.indexOf(existing), limits.buttons)) throw new Error(locked);
    } else if (!hasRoom(limits.buttons, buttons.length)) {
      throw new Error(buttonLimitMessage(limits));
    }
    const fields = clean(input, limits);
    let login: StoredLogin;
    if (input.login.mode === "ask") {
      login = { mode: "ask" };
    } else {
      const username = input.login.username.trim();
      if (!username) throw new Error("Type the username for the saved login.");
      const keep =
        existing?.login.mode === "saved" && !input.login.password ? existing.login.password : null;
      if (!keep && !input.login.password) throw new Error("Type the password for the saved login.");
      login = { mode: "saved", username, password: keep ?? seal(input.login.password) };
    }
    const button: StoredButton = {
      id: existing?.id ?? randomUUID(),
      ...fields,
      login,
      createdBy: existing?.createdBy ?? by,
      updated: new Date().toISOString(),
    };
    await write(
      existing
        ? buttons.map((item) => (item.id === button.id ? button : item))
        : [...buttons, button],
    );
    return { button, added: !existing };
  });
}

/**
 * Makes a copy of a button: the same devices, commands and login (a saved password is copied as
 * it is stored, encrypted), named "<name> (copy)". It counts toward the button limit. A button
 * that runs a backup job can't be copied: there is one per job.
 */
export function duplicateButton(id: string, limits: Limits, by: string): Promise<StoredButton> {
  return exclusive(async () => {
    const buttons = await loadButtons();
    const original = buttons.find((item) => item.id === id);
    if (!original) throw new Error("That button was deleted. Reload the page.");
    if (original.backupJobId)
      throw new Error("A button that runs a backup job can't be copied: each job has one button.");
    if (!hasRoom(limits.buttons, buttons.length)) throw new Error(buttonLimitMessage(limits));
    // "Name (copy)", then "Name (copy 2)"… whichever is free, kept within 60 characters.
    const taken = new Set(buttons.map((item) => item.name.toLowerCase()));
    let name = "";
    for (let n = 1; !name || taken.has(name.toLowerCase()); n++) {
      const suffix = n === 1 ? " (copy)" : ` (copy ${n})`;
      name = `${original.name.slice(0, 60 - suffix.length).trimEnd()}${suffix}`;
    }
    // The same checks as saving one by hand (a button with more devices than the license allows can't be copied).
    const fields = clean(
      {
        name,
        devices: original.devices,
        commands: original.commands,
        commandWait: original.commandWait,
        note: original.note,
        roles: original.roles,
        login: { mode: "ask" },
      },
      limits,
    );
    const copy: StoredButton = {
      id: randomUUID(),
      ...fields,
      login: original.login,
      createdBy: by,
      updated: new Date().toISOString(),
    };
    // Placed right after the original, so it shows next to it.
    const at = buttons.indexOf(original) + 1;
    await write([...buttons.slice(0, at), copy, ...buttons.slice(at)]);
    return copy;
  });
}

/**
 * Puts the buttons in the order given (arranged by dragging on the page). The order is shared by
 * everyone, and is also the order the license counts in: when a license ends, the first buttons
 * stay usable. `ids` must hold exactly the current buttons, so a page out of date changes nothing.
 */
export function reorderButtons(ids: string[]): Promise<StoredButton[]> {
  return exclusive(async () => {
    const buttons = await loadButtons();
    const byId = new Map(buttons.map((item) => [item.id, item]));
    if (
      ids.length !== buttons.length ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !byId.has(id))
    ) {
      throw new Error("The buttons changed meanwhile. Reload the page and arrange them again.");
    }
    const ordered = ids.map((id) => byId.get(id)!);
    await write(ordered);
    return ordered;
  });
}

export function deleteButton(id: string): Promise<StoredButton | null> {
  return exclusive(async () => {
    const buttons = await loadButtons();
    const gone = buttons.find((item) => item.id === id) ?? null;
    if (!gone) return null;
    await write(buttons.filter((item) => item.id !== id));
    await rm(runFile(id), { force: true });
    return gone;
  });
}

/**
 * Takes a deleted role off every button's list of who can run it. A button that listed only that
 * role is left to Admin only: deleting a role never opens a button to more people. Returns the
 * names of the buttons changed.
 */
export function forgetRole(role: string): Promise<string[]> {
  return exclusive(async () => {
    const buttons = await loadButtons();
    const changed = buttons.filter((item) => item.roles?.includes(role));
    if (!changed.length) return [];
    await write(
      buttons.map((item) =>
        item.roles?.includes(role) ? { ...item, roles: withoutRoles(item.roles, [role]) } : item,
      ),
    );
    return changed.map((item) => item.name);
  });
}

// ---- Panel settings ------------------------------------------------------------------------

/** Settings of the whole Buttons panel, kept in data/buttons-settings.json. */
const settingsFile = () => path.join(process.cwd(), "data", "buttons-settings.json");

/** How buttons someone may not run show: greyed out (the standard, so nothing disappears) or hidden. */
export async function loadNoAccess(): Promise<NoAccessMode> {
  try {
    const parsed = JSON.parse(await readFile(settingsFile(), "utf8")) as { noAccess?: unknown };
    return parsed.noAccess === "hide" ? "hide" : "grey";
  } catch {
    return "grey";
  }
}

export async function saveNoAccess(mode: NoAccessMode): Promise<void> {
  await mkdir(path.dirname(settingsFile()), { recursive: true });
  const temp = `${settingsFile()}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify({ noAccess: mode }, null, 2), { mode: 0o600 });
  await rename(temp, settingsFile());
}

/** The saved login of a button, decrypted, for running it. */
export function savedLogin(button: StoredButton): { username: string; password: string } | null {
  return button.login.mode === "saved"
    ? { username: button.login.username, password: open(button.login.password) }
    : null;
}

// ---- Run history ---------------------------------------------------------------------------

const runFile = (id: string) => path.join(runsDir(), `${id.replace(/[^\w-]/g, "")}.json`);

/** A button's kept runs, oldest first. */
export async function loadRuns(id: string): Promise<ButtonRun[]> {
  try {
    const parsed = JSON.parse(await readFile(runFile(id), "utf8")) as { runs?: unknown };
    return Array.isArray(parsed.runs) ? (parsed.runs as ButtonRun[]) : [];
  } catch {
    return [];
  }
}

/** Adds a finished run, keeping only the newest ones. */
export async function saveRun(run: ButtonRun): Promise<void> {
  const runs = [...(await loadRuns(run.buttonId)).filter((item) => item.id !== run.id), run].slice(
    -KEEP_RUNS,
  );
  await mkdir(runsDir(), { recursive: true });
  const temp = `${runFile(run.buttonId)}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify({ runs }), { mode: 0o600 });
  await rename(temp, runFile(run.buttonId));
}
