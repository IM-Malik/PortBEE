import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { open, seal } from "../crypto/secret-box.server.ts";
import { loadInventory } from "./store.server.ts";
import {
  loginLookup,
  tidyTargets,
  type LoginCoverage,
  type LoginScope,
  type LoginTargets,
  type LoginView,
} from "./logins.ts";
import type { Inventory } from "./types.ts";

/**
 * Device logins, kept in data/device-logins.json. Passwords are encrypted (crypto/secret-box) and
 * never leave the server: the pages get names and usernames only. Shared logins are for everyone
 * (admins manage them); personal ones belong to one PortBee user and only they see or use them.
 */

type Stored = LoginTargets & {
  id: string;
  name: string;
  username: string;
  /** Encrypted. */
  pass: string;
  updatedBy: string | null;
  updatedAt: string | null;
};

/** `migrated`: the older saved logins (Config Backups, Buttons) were moved in. */
type File = { shared: Stored[]; personal: Record<string, Stored[]>; migrated?: boolean };

const file = () => path.join(process.cwd(), "data", "device-logins.json");
const EMPTY: File = { shared: [], personal: {} };

function cleanList(value: unknown): Stored[] {
  if (!Array.isArray(value)) return [];
  const strings = (list: unknown) =>
    Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
  return value
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .filter(
      (item) =>
        typeof item.id === "string" &&
        typeof item.username === "string" &&
        typeof item.pass === "string",
    )
    .map((item) => ({
      id: item.id as string,
      name:
        typeof item.name === "string" && item.name.trim() ? item.name : (item.username as string),
      username: item.username as string,
      pass: item.pass as string,
      groups: strings(item.groups),
      devices: strings(item.devices),
      excluded: strings(item.excluded),
      updatedBy: typeof item.updatedBy === "string" ? item.updatedBy : null,
      updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : null,
    }));
}

async function readFileOnly(): Promise<File> {
  try {
    const parsed = JSON.parse(await readFile(file(), "utf8")) as Partial<File>;
    const personal: Record<string, Stored[]> = {};
    for (const [user, list] of Object.entries(parsed.personal ?? {}))
      personal[user] = cleanList(list);
    return { shared: cleanList(parsed.shared), personal, migrated: parsed.migrated === true };
  } catch {
    return EMPTY;
  }
}

/** The saved logins. The first time, the older saved logins are moved in (see logins-migrate.server.ts). */
export async function readLogins(): Promise<File> {
  const current = await readFileOnly();
  if (current.migrated) return current;
  const { olderLogins } = await import("./logins-migrate.server.ts");
  const found = await olderLogins();
  await change((latest) => {
    if (latest.migrated) return { next: latest, result: null };
    const next: File = {
      shared: [...found.shared, ...latest.shared],
      personal: { ...latest.personal },
      migrated: true,
    };
    for (const [user, list] of Object.entries(found.personal))
      next.personal[user] = [...list, ...(next.personal[user] ?? [])];
    return { next, result: null };
  });
  return readFileOnly();
}

// One change at a time, so two saves can't overwrite each other.
let queue: Promise<unknown> = Promise.resolve();
async function change<T>(edit: (current: File) => { next: File; result: T }): Promise<T> {
  const run = queue.then(async () => {
    const { next, result } = edit(await readFileOnly());
    await mkdir(path.dirname(file()), { recursive: true });
    const temp = `${file()}.${process.pid}.tmp`;
    await writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    await rename(temp, file());
    return result;
  });
  queue = run.catch(() => undefined);
  return run;
}

const view = (login: Stored, scope: LoginScope): LoginView => ({
  id: login.id,
  name: login.name,
  username: login.username,
  scope,
  groups: login.groups,
  devices: login.devices,
  excluded: login.excluded,
  updatedBy: login.updatedBy,
  updatedAt: login.updatedAt,
});

/** The logins one PortBee user can see: the shared ones and their own. */
export async function loginsFor(user: string): Promise<LoginView[]> {
  const stored = await readLogins();
  return [
    ...stored.shared.map((login) => view(login, "shared")),
    ...(stored.personal[user] ?? []).map((login) => view(login, "personal")),
  ];
}

/** For each device, the login it uses for this user (never a password). */
export async function coverageFor(
  user: string | null,
  inventory?: Inventory,
): Promise<LoginCoverage> {
  const inv = inventory ?? (await loadInventory());
  const stored = await readLogins();
  const personal = user ? (stored.personal[user] ?? []) : [];
  const out: LoginCoverage = {};
  const lookup = loginLookup(inv, personal, stored.shared);
  for (const device of inv.devices) {
    const found = lookup(device.ip);
    out[device.ip] = found
      ? {
          id: found.id,
          name: found.name,
          username: found.username,
          scope: personal.includes(found) ? "personal" : "shared",
        }
      : null;
  }
  return out;
}

export type DeviceLogin = { username: string; password: string; name: string };

/**
 * Who signs in to each device, for one run. `user` is the PortBee user running it (their personal
 * logins come first); null for scheduled runs, which use shared logins only. Each password is
 * decrypted only when a device needs it.
 */
export async function loginResolver(
  user: string | null,
): Promise<(ip: string) => DeviceLogin | null> {
  const inventory = await loadInventory();
  const stored = await readLogins();
  const personal = user ? (stored.personal[user] ?? []) : [];
  const opened = new Map<string, string>();
  const lookup = loginLookup(inventory, personal, stored.shared);
  return (ip) => {
    const found = lookup(ip);
    if (!found) return null;
    if (!opened.has(found.id)) opened.set(found.id, open(found.pass));
    return { username: found.username, password: opened.get(found.id)!, name: found.name };
  };
}

/**
 * What a tool signs in with: a login typed for this run (used on every device), or else each
 * device's own login. A device with neither is reported by the tool.
 */
export async function loginsForRun(
  user: string | null,
  typed: { username?: string; password?: string } | undefined,
): Promise<(ip: string) => DeviceLogin | null> {
  const username = typed?.username?.trim();
  if (username && typed?.password) {
    const once = { username, password: typed.password, name: "typed for this run" };
    return () => once;
  }
  return loginResolver(user);
}

/** The message for a device that has no login. */
export const NO_LOGIN =
  "No login for this device. Add one on the Devices page (Logins), or type one in the bar for this run.";

export type LoginInput = LoginTargets & {
  id: string | null;
  name: string;
  username: string;
  /** A new password; "" keeps the saved one (when editing). */
  password: string;
};

/** Adds or changes a login. Shared ones need an admin (checked by the caller). */
export async function saveLogin(
  scope: LoginScope,
  user: string,
  input: LoginInput,
): Promise<LoginView> {
  await readLogins();
  const inventory = await loadInventory();
  const targets = tidyTargets(inventory, input);
  return change((current) => {
    const list = scope === "shared" ? current.shared : (current.personal[user] ?? []);
    const before = input.id ? list.find((login) => login.id === input.id) : undefined;
    if (input.id && !before) throw new Error("That login was deleted. Reload the page.");
    if (!before && !input.password) throw new Error("Type the password.");
    const name = input.name.trim() || input.username.trim();
    if (
      list.some((login) => login.id !== input.id && login.name.toLowerCase() === name.toLowerCase())
    ) {
      throw new Error(`There is already a login called "${name}".`);
    }
    const saved: Stored = {
      id: before?.id ?? randomUUID(),
      name,
      username: input.username.trim(),
      pass: input.password ? seal(input.password) : before!.pass,
      ...targets,
      updatedBy: user,
      updatedAt: new Date().toISOString(),
    };
    const nextList = before
      ? list.map((login) => (login.id === before.id ? saved : login))
      : [...list, saved];
    const next =
      scope === "shared"
        ? { ...current, shared: nextList }
        : { ...current, personal: { ...current.personal, [user]: nextList } };
    return { next, result: view(saved, scope) };
  });
}

export async function deleteLogin(scope: LoginScope, user: string, id: string): Promise<string> {
  await readLogins();
  return change((current) => {
    const list = scope === "shared" ? current.shared : (current.personal[user] ?? []);
    const gone = list.find((login) => login.id === id);
    if (!gone) throw new Error("That login was deleted already.");
    const nextList = list.filter((login) => login.id !== id);
    const next =
      scope === "shared"
        ? { ...current, shared: nextList }
        : { ...current, personal: { ...current.personal, [user]: nextList } };
    return { next, result: gone.name };
  });
}

/** The password of one login, for testing it (server only). */
export async function passwordOf(
  scope: LoginScope,
  user: string,
  id: string,
): Promise<{ username: string; password: string } | null> {
  const stored = await readLogins();
  const list = scope === "shared" ? stored.shared : (stored.personal[user] ?? []);
  const found = list.find((login) => login.id === id);
  return found ? { username: found.username, password: open(found.pass) } : null;
}

/** A PortBee user was deleted: their personal device logins go with them. */
export async function forgetUserLogins(user: string): Promise<void> {
  await change((current) => {
    const personal = { ...current.personal };
    delete personal[user];
    return { next: { ...current, personal }, result: null };
  });
}

/**
 * A login typed when running something, with "remember" on: kept as one of this person's own
 * device logins, on those devices. If they already have a personal login with that username, it
 * gets the new password and the devices are added to it; otherwise a new one is made.
 */
export async function rememberPersonal(
  user: string,
  login: { username: string; password: string },
  ips: string[],
): Promise<void> {
  const existing = (await readLogins()).personal[user]?.find(
    (item) => item.username === login.username,
  );
  await saveLogin("personal", user, {
    id: existing?.id ?? null,
    name: existing?.name ?? login.username,
    username: login.username,
    password: login.password,
    groups: existing?.groups ?? [],
    devices: [...new Set([...(existing?.devices ?? []), ...ips])],
    excluded: (existing?.excluded ?? []).filter((ip) => !ips.includes(ip)),
  });
}
