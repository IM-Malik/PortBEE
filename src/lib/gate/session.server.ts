import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { readJsonFile, withFileLock, writeJsonFile } from "../files/json-file.server.ts";

import { FEATURES } from "../edition.ts";
import { hasFeature } from "../license/store.server.ts";
import {
  allows,
  LEVEL_NAMES,
  areaOf,
  type AreaId,
  type Level,
  type Permissions,
} from "../users/permissions.ts";
import { permissionsOf, roleExists, roleNamer } from "../users/roles.server.ts";
import type { Role, UserRow } from "../users/types.ts";
import { LoginThrottle, throttleKeys } from "./throttle.ts";

// The first request after a start also starts the scheduled-backup checker (it does nothing
// unless a schedule is on). Skipped in tests.
if (!process.env.NODE_TEST_CONTEXT) {
  void import("../backups/scheduler.server.ts")
    .then((mod) => mod.ensureScheduler())
    .catch(() => undefined);
}

const COOKIE = "portbee_session";
/** The cookie's name from when PortBee was called Portcurse: still accepted, so nobody is signed out by the rename. */
const OLD_COOKIE = "portcurse_session";
/** How long a sign-in lasts: 12 hours. */
const SESSION_SECONDS = 60 * 60 * 12;
const usersPath = () => path.join(process.cwd(), "data", "users.json");

/**
 * The owner is the first account; it cannot be removed or made read-only.
 * Accounts saved before roles existed have no role and count as admins.
 */
type User = {
  username: string;
  hash: string;
  created?: string;
  role?: Role;
  /**
   * "directory": signs in through LDAP/AD. "sso": signs in through an OpenID Connect provider.
   * For both, the role comes from groups at each sign-in and there is no local password.
   */
  source?: "local" | "directory" | "sso";
  /** Goes up to end every session of this user (sign-out, role change). */
  sessions?: number;
};

let savedSecret: string | null = null;

/**
 * The key that signs sign-in cookies. GATE_SECRET wins if it is set. Otherwise PortBee makes a
 * random one on first start and keeps it in data/session-secret, so nothing has to be set by hand
 * and sign-ins survive restarts. Deleting that file signs everyone out.
 */
function secret(): string {
  const value = process.env.GATE_SECRET;
  if (value && value.length >= 16) return value;
  if (savedSecret) return savedSecret;
  const file = path.join(process.cwd(), "data", "session-secret");
  try {
    const existing = readFileSync(file, "utf8").trim();
    if (existing.length >= 32) return (savedSecret = existing);
    // Too short to be one PortBee made: a new one only signs everyone out.
  } catch (err) {
    // Not made yet is fine. Unreadable (permissions) is said plainly, not papered over (S-17).
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT")
      throw new Error(
        `data/session-secret can't be read (${code ?? "read error"}). Give the PortBee user read access to it again, then restart PortBee.`,
        { cause: err },
      );
  }
  const made = randomBytes(32).toString("hex");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${made}\n`, { mode: 0o600 });
  return (savedSecret = made);
}

/**
 * scrypt off the main thread (audit S-8): a sign-in no longer stops every other request for the
 * 30-80 ms the hashing takes.
 */
function scryptAsync(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password, salt, 32, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("base64url");
  const hash = (await scryptAsync(password, salt)).toString("base64url");
  return `scrypt$${salt}$${hash}`;
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [kind, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const next = await scryptAsync(password, salt);
  const prev = Buffer.from(hash, "base64url");
  return next.length === prev.length && timingSafeEqual(next, prev);
}

/**
 * Every account. No file yet: none (a fresh install). A file that can't be read throws instead of
 * reading as "no accounts", which would open the setup page or let GATE_USER replace everyone (C-5).
 */
async function loadUsers(): Promise<User[]> {
  const parsed = await readJsonFile<User[] | null>(usersPath(), () => null);
  return Array.isArray(parsed) ? parsed : [];
}

/** Read, change and write users.json one change at a time (audit C-2). */
function usersLocked<T>(work: () => Promise<T>): Promise<T> {
  return withFileLock(usersPath(), work);
}

async function ensureUsers(): Promise<User[]> {
  // Optional shortcut for scripted installs: only when there is no users file at all, never over
  // one that exists (C-5). Normally the first account is made on the setup page.
  const stored = await readJsonFile<User[] | null>(usersPath(), () => null);
  if (stored !== null) {
    // The first account exists: the password isn't needed any more, so it doesn't stay in the
    // environment of every program PortBee starts (S-19).
    delete process.env.GATE_PASSWORD;
    return Array.isArray(stored) ? stored : [];
  }
  const username = process.env.GATE_USER?.trim();
  const password = process.env.GATE_PASSWORD;
  if (!username || !password) return [];
  const users: User[] = [
    {
      username,
      hash: await hashPassword(password),
      created: new Date().toISOString(),
      role: "owner",
    },
  ];
  await saveUsers(users);
  delete process.env.GATE_PASSWORD;
  await rm(setupCodePath(), { force: true });
  return users;
}

/** Accounts made before owners existed: the first one in the file is the owner. */
function ownerName(users: User[]): string | null {
  return (users.find((user) => user.role === "owner") ?? users[0])?.username ?? null;
}

// ---- First start: the one-time setup code ------------------------------------------------

const setupCodePath = () => path.join(process.cwd(), "data", "setup-code.txt");
// No 0/O or 1/I/L, so the code is easy to read off a console.
const CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
let shownThisRun = false;

function newCode(): string {
  const bytes = randomBytes(8);
  const chars = [...bytes].map((byte) => CODE_LETTERS[byte % CODE_LETTERS.length]);
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** The setup code, made on first need and kept in data/setup-code.txt until setup is done. */
async function setupCode(): Promise<string> {
  let code: string | null;
  try {
    code = (await readFile(setupCodePath(), "utf8")).trim() || null;
  } catch {
    code = null;
  }
  if (!code) {
    code = newCode();
    await mkdir(path.dirname(setupCodePath()), { recursive: true });
    await writeFile(setupCodePath(), `${code}\n`, { mode: 0o600 });
  }
  if (!shownThisRun) {
    shownThisRun = true;
    const lines = [
      "PortBee first-time setup",
      `Setup code: ${code}`,
      "Open PortBee in a browser and enter this code",
      "to create the owner account.",
      "(Also saved in data/setup-code.txt)",
    ];
    const width = Math.max(...lines.map((line) => line.length)) + 2;
    console.log(
      [
        "",
        `  ┌${"─".repeat(width)}┐`,
        ...lines.map((line) => `  │ ${line.padEnd(width - 1)}│`),
        `  └${"─".repeat(width)}┘`,
        "",
      ].join("\n"),
    );
  }
  return code;
}

/** True while no account exists yet. Makes (and prints) the setup code when it is. */
export async function setupNeeded(): Promise<boolean> {
  if ((await ensureUsers()).length > 0) return false;
  await setupCode();
  return true;
}

let settingUp: Promise<unknown> | null = null;

/** Creates the owner account with the setup code. Works only while no account exists. */
export async function completeSetup(
  code: string,
  username: string,
  password: string,
  address: string | null,
): Promise<string> {
  const keys = throttleKeys("#setup", address);
  const wait = throttle.waitSeconds(keys);
  if (wait > 0)
    throw new LoginBlockedError(`Too many wrong codes. Try again in ${Math.ceil(wait / 60)} min.`);
  // One setup at a time, so two browsers cannot both create an owner.
  while (settingUp) await settingUp.catch(() => undefined);
  const run = usersLocked(async () => {
    if ((await loadUsers()).length > 0) throw new Error("Setup is already done. Sign in instead.");
    const expected = Buffer.from(normalizeCode(await setupCode()));
    const given = Buffer.from(normalizeCode(code));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throttle.fail(keys);
      throw new Error(
        "That setup code is wrong. Copy it from the server console or data/setup-code.txt.",
      );
    }
    const name = checkNewUser(username, password);
    await saveUsers([
      {
        username: name,
        hash: await hashPassword(password),
        created: new Date().toISOString(),
        role: "owner",
      },
    ]);
    await rm(setupCodePath(), { force: true });
    throttle.succeed(keys);
    return name;
  });
  settingUp = run;
  try {
    return await run;
  } finally {
    settingUp = null;
  }
}

/** Writes users.json in one step (private: 0600). Callers that read first hold usersLocked. */
async function saveUsers(users: User[]): Promise<void> {
  await writeJsonFile(usersPath(), users, { mode: 0o600 });
}

/**
 * Each sign-in cookie carries this; a cookie whose stamp no longer matches is signed out. It
 * changes when the password changes, and when the user's session version goes up (audit S-6): on
 * sign-out (every browser, not just this one), on a role change, and on removal. Directory and SSO
 * users never change their placeholder hash, so the version is what ends their sessions.
 */
function stampOf(user: User): string {
  return createHash("sha256")
    .update(`${user.hash}:${user.sessions ?? 0}`)
    .digest("base64url")
    .slice(0, 12);
}

/** Ends every session of one user (all browsers). */
export async function endSessions(username: string): Promise<void> {
  await usersLocked(async () => {
    const users = await loadUsers();
    if (!users.some((row) => row.username === username)) return;
    await saveUsers(
      users.map((row) =>
        row.username === username ? { ...row, sessions: (row.sessions ?? 0) + 1 } : row,
      ),
    );
  });
}

// ---- Managing users (Settings → Users) -------------------------------------------------

const USERNAME = /^[A-Za-z0-9._@-]{1,40}$/;
const RESERVED_NAMES = ["__proto__", "constructor", "prototype"];
export const MIN_PASSWORD = 10;

function checkNewPassword(password: string) {
  if (password.length < MIN_PASSWORD)
    throw new Error(`Use a password of at least ${MIN_PASSWORD} characters.`);
}

/** Returns the cleaned username, or throws why the name or password cannot be used. */
function checkNewUser(username: string, password: string): string {
  const name = username.trim();
  if (!USERNAME.test(name))
    throw new Error("Usernames are 1 to 40 letters, digits, dots, dashes, underscores or @.");
  if (RESERVED_NAMES.includes(name.toLowerCase()))
    throw new Error(`"${name}" can't be a username. Choose another.`);
  checkNewPassword(password);
  return name;
}

/** The role saved for an account. */
function savedRole(user: User, users: User[]): Role {
  if (user.username === ownerName(users)) return "owner";
  // Accounts saved before roles existed have none, and count as admins.
  return user.role && user.role !== "owner" ? user.role : "admin";
}

export async function listUsers(): Promise<UserRow[]> {
  const users = await ensureUsers();
  // One read of roles.json for every row, not one per user (E-1).
  const nameOf = await roleNamer();
  return users.map((user) => {
    const role = savedRole(user, users);
    return {
      username: user.username,
      created: user.created ?? null,
      owner: role === "owner",
      role,
      roleName: nameOf(role),
      source: user.source ?? "local",
    };
  });
}

/** Makes an account an admin or read-only. Needs a license with roles. The owner's role never changes. */
export async function setUserRole(username: string, role: Role): Promise<UserRow[]> {
  if (!(await hasFeature(FEATURES.roles))) throw new Error("Roles need PortBee Pro or Enterprise.");
  if (role === "owner" || !(await roleExists(role))) throw new Error("That role no longer exists.");
  await usersLocked(async () => {
    const users = await ensureUsers();
    const user = users.find((row) => row.username === username);
    if (!user) throw new Error("That user no longer exists.");
    if (username === ownerName(users)) throw new Error("The owner is always an admin.");
    if (user.source === "directory" || user.source === "sso")
      throw new Error("This user's role comes from their groups at sign-in.");
    // Their open sessions end, so the new role applies at once (S-6).
    await saveUsers(
      users.map((row) =>
        row.username === username ? { ...row, role, sessions: (row.sessions ?? 0) + 1 } : row,
      ),
    );
  });
  return listUsers();
}

export async function addUser(
  username: string,
  password: string,
  role: Role = "admin",
): Promise<UserRow[]> {
  const name = checkNewUser(username, password);
  if (role !== "admin" && !(await hasFeature(FEATURES.roles)))
    throw new Error(
      role === "viewer"
        ? "Read-only users need PortBee Pro or Enterprise."
        : "Roles need PortBee Pro or Enterprise.",
    );
  if (role === "owner" || !(await roleExists(role))) throw new Error("That role no longer exists.");
  await usersLocked(async () => {
    const users = await ensureUsers();
    if (users.some((user) => user.username.toLowerCase() === name.toLowerCase())) {
      throw new Error(`There is already a user called ${name}.`);
    }
    await saveUsers([
      ...users,
      {
        username: name,
        hash: await hashPassword(password),
        created: new Date().toISOString(),
        role,
      },
    ]);
  });
  return listUsers();
}

/** `actor` is who is signed in. Changing your own password needs your current one. */
export async function setUserPassword(
  actor: string,
  username: string,
  password: string,
  current?: string,
): Promise<UserRow[]> {
  checkNewPassword(password);
  await usersLocked(async () => {
    const users = await ensureUsers();
    const user = users.find((row) => row.username === username);
    if (!user) throw new Error("That user no longer exists.");
    if (user.source === "directory" || user.source === "sso") {
      throw new Error(
        "This user signs in with their company account and changes the password there, not here.",
      );
    }
    // The owner is above every admin: only the owner sets the owner's password (audit S-1).
    if (username === ownerName(users) && actor !== username)
      throw new Error("Only the owner can change the owner's password.");
    if (username === actor && !(await checkPassword(current ?? "", user.hash)))
      throw new Error("Your current password is wrong.");
    const hash = await hashPassword(password);
    await saveUsers(users.map((row) => (row.username === username ? { ...row, hash } : row)));
  });
  // Changing your own password would otherwise sign you out too: give this browser a fresh cookie.
  if (username === actor) await setSession(username);
  return listUsers();
}

export async function removeUser(actor: string, username: string): Promise<UserRow[]> {
  if (username === actor)
    throw new Error("You cannot remove yourself. Sign in as another user to do that.");
  await usersLocked(async () => {
    const users = await ensureUsers();
    if (!users.some((row) => row.username === username))
      throw new Error("That user no longer exists.");
    if (username === ownerName(users)) throw new Error("The owner account cannot be removed.");
    if (users.length <= 1) throw new Error("PortBee needs at least one user.");
    await saveUsers(users.filter((row) => row.username !== username));
  });
  return listUsers();
}

// Checked against when the username is unknown, so a wrong username and a wrong
// password take the same time and the response does not reveal which accounts exist.
/** Checked against for a name that isn't an account, so it takes as long as a real check. */
let decoy: Promise<string> | null = null;
const decoyHash = () => (decoy ??= hashPassword(randomBytes(12).toString("base64url")));

const throttle = new LoginThrottle();

/** Why a name from the directory or the sign-in provider can't be a PortBee account, or null. */
export function externalNameProblem(username: string): string | null {
  // eslint-disable-next-line no-control-regex -- finding control characters is the point
  if (!username || username.length > 100 || /[\u0000-\u001f\u007f]/.test(username)) {
    return "The sign-in provider sent a username PortBee can't use (empty, too long, or with control characters).";
  }
  if (
    ["__proto__", "constructor", "prototype", "tostring", "valueof", "hasownproperty"].includes(
      username.trim().toLowerCase(),
    )
  ) {
    return "The sign-in provider sent a username PortBee can't use.";
  }
  return null;
}

export class LoginBlockedError extends Error {}

/**
 * Returns the username on success, null on a wrong login (see verifyAccount for directory details).
 * Throws LoginBlockedError when too many recent failures came from this username or this address.
 */
export async function verifyUser(
  username: string,
  password: string,
  address: string | null = null,
): Promise<string | null> {
  const result = await verifyAccount(username, password, address);
  return "username" in result ? result.username : null;
}

/**
 * Why company sign-in is off when the only reason is the license: set up and switched on, but the
 * license no longer includes it. null otherwise (not set up, switched off, or still licensed).
 */
export async function lapsedSignIn(kind: "directory" | "sso"): Promise<string | null> {
  if (kind === "sso") {
    if (await hasFeature(FEATURES.sso)) return null;
    const { loadSso } = await import("../sso/settings.server.ts");
    if (!(await loadSso()).enabled) return null;
    return "Single sign-on is turned off because this PortBee's license has ended. Ask your PortBee owner to renew it, or sign in with a local account.";
  }
  if (await hasFeature(FEATURES.ldap)) return null;
  const { loadLdap } = await import("../directory/settings.server.ts");
  if (!(await loadLdap()).enabled) return null;
  return "Directory sign-in is turned off because this PortBee's license has ended. Ask your PortBee owner to renew it, or sign in with a local account.";
}

/** The directory settings, when directory sign-in is on and the license includes it. */
export async function directoryActive() {
  if (!(await hasFeature(FEATURES.ldap))) return null;
  const { ldapBindPassword, loadLdap } = await import("../directory/settings.server.ts");
  const settings = await loadLdap();
  if (!settings.enabled) return null;
  return { settings, bindPassword: await ldapBindPassword() };
}

/**
 * Local accounts first. A name that is not a local account is tried against the directory
 * (LDAP / Active Directory) when that is turned on. Throws LoginBlockedError when too many
 * recent failures came from this username or this address.
 */
export async function verifyAccount(
  username: string,
  password: string,
  address: string | null = null,
): Promise<{ username: string; via: "local" | "directory" } | { error: string }> {
  const keys = throttleKeys(username, address);
  // Someone guessing a name from elsewhere must not lock its owner out (S-7): from an address this
  // user has signed in from before, only that address's own failures count.
  const wait = throttle.waitSeconds(
    throttle.knownAddress(username, address)
      ? keys.filter((key) => !key.startsWith("user:"))
      : keys,
  );
  if (wait > 0) {
    throw new LoginBlockedError(
      `Too many failed attempts. Try again in ${Math.ceil(wait / 60)} min.`,
    );
  }
  const wrong = { error: "Wrong username or password." };
  const name = username.trim();
  const users = await ensureUsers();
  const user = users.find((row) => row.username === name);
  if (user && (user.source ?? "local") === "local") {
    if (!(await checkPassword(password, user.hash))) {
      throttle.fail(keys);
      return wrong;
    }
    throttle.succeed(keys);
    throttle.rememberAddress(username, address);
    return { username: user.username, via: "local" };
  }

  const directory = await directoryActive();
  if (!directory) {
    await checkPassword(password, await decoyHash()); // same time as a real check
    // Set up, but switched off because the license ended: say so, rather than blame the password.
    // (Said for any name that isn't a local account, so it tells nothing about who exists. Not a
    // failed try either: no password was checked.)
    const lapsed = await lapsedSignIn(user?.source === "sso" ? "sso" : "directory");
    if (lapsed) return { error: lapsed };
    throttle.fail(keys);
    return wrong;
  }
  const { ldapAuthenticate } = await import("../directory/ldap.server.ts");
  const result = await ldapAuthenticate(directory.settings, directory.bindPassword, name, password);
  if (!result.ok) {
    // An unreachable directory is not the person's fault: do not count it as a failed try.
    if (result.reason !== "error") throttle.fail(keys);
    return result.reason === "unknown" || result.reason === "password"
      ? wrong
      : { error: result.message };
  }

  const saved = await rememberExternal(result.username, result.role, "directory");
  if ("error" in saved) return saved;
  throttle.succeed(keys);
  return { username: saved.username, via: "directory" };
}

/**
 * Keeps a record of a directory or SSO user, so roles, sign-out on removal and the audit log work
 * as for local users. The role is updated from groups at every sign-in.
 */
export async function rememberExternal(
  username: string,
  role: Role,
  source: "directory" | "sso",
): Promise<{ username: string } | { error: string }> {
  // Names from the directory or the sign-in provider are checked like local ones (S-11): no
  // control characters, a sane length, and none that would clash with built-in object names.
  const nameProblem = externalNameProblem(username);
  if (nameProblem) return { error: nameProblem };
  return usersLocked(async () => {
    const all = await loadUsers();
    const existing = all.find((row) => row.username.toLowerCase() === username.toLowerCase());
    if (existing && existing.source !== source) {
      return {
        error:
          existing.source === "local" || !existing.source
            ? "A local account already uses this name. Sign in with its local password."
            : "This name already signs in another way.",
      };
    }
    const record: User = {
      username,
      hash: existing?.hash ?? `${source}$${randomBytes(12).toString("base64url")}`,
      created: existing?.created ?? new Date().toISOString(),
      role,
      source,
      // A role from groups that changed since the last sign-in ends the old sessions (S-6).
      sessions:
        existing && existing.role !== role ? (existing.sessions ?? 0) + 1 : existing?.sessions,
    };
    await saveUsers(
      existing ? all.map((row) => (row === existing ? record : row)) : [...all, record],
    );
    return { username };
  });
}

/** True when SSO sign-in is turned on and the license includes it. */
export async function ssoActive(): Promise<boolean> {
  if (!(await hasFeature(FEATURES.sso))) return false;
  const { loadSso } = await import("../sso/settings.server.ts");
  return (await loadSso()).enabled;
}

/**
 * Signs a cookie's contents for one purpose ("session", "sso"), so one kind of cookie can never
 * pass as the other, whatever fields they gain later (audit S-9).
 */
function sign(purpose: "session" | "sso", payload: string): string {
  return createHmac("sha256", secret()).update(`${purpose}.${payload}`).digest("base64url");
}

export function makeSession(username: string, stamp?: string): string {
  const payload = Buffer.from(
    JSON.stringify({ u: username, s: stamp, exp: Date.now() + SESSION_SECONDS * 1000 }),
  ).toString("base64url");
  return `${payload}.${sign("session", payload)}`;
}

export function readSession(value: string | undefined): string | null {
  return readSessionData(value)?.u ?? null;
}

function readSessionData(value: string | undefined): { u: string; s?: string } | null {
  if (!value) return null;
  const [payload, mac] = value.split(".");
  if (!payload || !mac) return null;
  const expected = sign("session", payload);
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString()) as {
      u?: string;
      s?: string;
      exp?: number;
    };
    if (!data.u || !data.exp || data.exp < Date.now()) return null;
    return { u: data.u, s: data.s };
  } catch {
    return null;
  }
}

export async function currentUser(): Promise<string | null> {
  const { getCookie } = await import("@tanstack/react-start/server");
  return userForCookie(getCookie(COOKIE) ?? getCookie(OLD_COOKIE));
}

/** Who a sign-in cookie belongs to, if it is still good: signed, not expired, not ended since. */
export async function userForCookie(value: string | undefined): Promise<string | null> {
  return (await recordForCookie(value))?.user.username ?? null;
}

/** The account a sign-in cookie belongs to, with the users it was read from (one read of users.json). */
async function recordForCookie(
  value: string | undefined,
): Promise<{ user: User; users: User[] } | null> {
  const session = readSessionData(value);
  if (!session) return null;
  // The user must still exist, with the password the cookie was issued for.
  const users = await loadUsers();
  const user = users.find((row) => row.username === session.u);
  if (!user || session.s !== stampOf(user)) return null;
  // Directory and SSO users are signed out when that sign-in is turned off or the license ends.
  if (user.source === "directory" && !(await directoryActive())) return null;
  if (user.source === "sso" && !(await ssoActive())) return null;
  return { user, users };
}

export async function requireUser(): Promise<string> {
  const user = await currentUser();
  if (!user) throw new Error("Sign in first.");
  return user;
}

/** Who is signed in and what they may do right now. */
export async function currentAccount(): Promise<{
  username: string;
  role: Role;
  permissions: Permissions;
  source: "local" | "directory" | "sso";
} | null> {
  const { getCookie } = await import("@tanstack/react-start/server");
  // The account and its role from one read of users.json (E-1).
  const record = await recordForCookie(getCookie(COOKIE) ?? getCookie(OLD_COOKIE));
  if (!record) return null;
  const role = savedRole(record.user, record.users);
  return {
    username: record.user.username,
    role,
    permissions: await permissionsOf(role),
    source: record.user.source ?? "local",
  };
}

/** What an account may do right now: its saved role's permissions (roles stay in force after a license ends). */
export async function permissionsFor(username: string): Promise<Permissions | null> {
  const role = await roleFor(username);
  return role ? permissionsOf(role) : null;
}

const NEEDS: Record<Level, string> = { none: "", view: "see", use: "use", manage: "change" };

/**
 * For anything in an area (a tool or a part of Settings): the signed-in account's role must give
 * at least `level` there. Refusals are written to the audit log.
 */
export async function requireArea(area: AreaId, level: Level = "view"): Promise<string> {
  const account = await currentAccount();
  if (!account) throw new Error("Sign in first.");
  if (allows(account.permissions, area, level)) return account.username;
  const label = areaOf(area).label;
  const { audit } = await import("../audit/log.server.ts");
  await audit(
    "access.denied",
    `${label}: needs ${LEVEL_NAMES[level]}, has ${LEVEL_NAMES[account.permissions[area]]}`,
  );
  throw new Error(`Your role can't ${NEEDS[level]} ${label}. Ask an admin if you need to.`);
}

/** The role that applies to an account right now, or null if it does not exist. */
export async function roleFor(username: string): Promise<Role | null> {
  const users = await loadUsers();
  const user = users.find((row) => row.username === username);
  // Always the saved role. When the license ends, roles stay in force (they only restrict, so
  // keeping them gives nobody more than they had); they just can't be made, changed or given to
  // users until it is renewed. Never fall back to admin: a lapsed license must not hand a
  // helpdesk or read-only account the keys.
  return user ? savedRole(user, users) : null;
}

/** For the license: only the owner. */
export async function requireOwner(what = "change the license"): Promise<string> {
  const account = await currentAccount();
  if (!account) throw new Error("Sign in first.");
  if (account.role !== "owner") throw new Error(`Only the owner account can ${what}.`);
  return account.username;
}

/** PortBee runs behind a proxy that sets X-Forwarded-For and X-Forwarded-Proto (GATE_TRUST_PROXY=1). */
const behindProxy = () => process.env.GATE_TRUST_PROXY === "1";

/**
 * True when the browser reached us over HTTPS. A proxy's X-Forwarded-Proto counts only when
 * PortBee is told it runs behind one (audit S-10): anyone can send that header.
 */
async function viaHttps(): Promise<boolean> {
  const { getRequestProtocol } = await import("@tanstack/react-start/server");
  return getRequestProtocol({ xForwardedProto: behindProxy() }) === "https";
}

/**
 * Whether something secret typed in the browser (a root password) reached the server safely: over
 * HTTPS, or from this server itself.
 */
export async function privateConnection(): Promise<boolean> {
  if (await viaHttps()) return true;
  // A reverse proxy on this server, not declared with GATE_TRUST_PROXY, connects from 127.0.0.1
  // even when the browser reached it over plain HTTP: then the address proves nothing.
  const { getRequestHeader } = await import("@tanstack/react-start/server");
  if (!behindProxy() && (getRequestHeader("x-forwarded-for") || getRequestHeader("forwarded")))
    return false;
  const address = await clientAddress();
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

/**
 * Who is asking. Behind a proxy: the last X-Forwarded-For entry, the one the proxy itself added
 * (audit S-7). The client writes the first entries, so taking the first let anyone pick their own
 * address with every try.
 */
export async function clientAddress(): Promise<string | null> {
  const { getRequestHeader, getRequestIP } = await import("@tanstack/react-start/server");
  if (behindProxy()) {
    const last = getRequestHeader("x-forwarded-for")?.split(",").at(-1)?.trim();
    if (last) return last;
  }
  return getRequestIP() ?? null;
}

/** A sign-in cookie's value for this user, as it stands now. */
export async function sessionCookieFor(username: string): Promise<string> {
  const user = (await loadUsers()).find((row) => row.username === username);
  return makeSession(username, user ? stampOf(user) : undefined);
}

export async function setSession(username: string): Promise<void> {
  const { setCookie } = await import("@tanstack/react-start/server");
  setCookie(COOKIE, await sessionCookieFor(username), {
    path: "/",
    httpOnly: true,
    secure: await viaHttps(),
    sameSite: "lax",
    maxAge: SESSION_SECONDS,
  });
}

// ---- SSO: what to remember while the person is at the sign-in provider ------------------

const SSO_COOKIE = "portbee_sso";

/** Signed and short-lived (10 minutes), so it cannot be forged or reused later. */
export async function setSsoPending(pending: {
  state: string;
  nonce: string;
  verifier: string;
  /** Test SSO sign-in: the account that started it. Nobody is signed in by a test. */
  test?: string;
}): Promise<void> {
  const { setCookie } = await import("@tanstack/react-start/server");
  const payload = Buffer.from(
    JSON.stringify({ ...pending, exp: Date.now() + 10 * 60_000 }),
  ).toString("base64url");
  setCookie(SSO_COOKIE, `${payload}.${sign("sso", payload)}`, {
    path: "/",
    httpOnly: true,
    secure: await viaHttps(),
    // "lax" lets the cookie come back with the provider's redirect to PortBee.
    sameSite: "lax",
    maxAge: 600,
  });
}

/** Reads and clears the SSO cookie. Null if missing, tampered with or expired. */
export async function takeSsoPending(): Promise<{
  state: string;
  nonce: string;
  verifier: string;
  test?: string;
} | null> {
  const { getCookie, setCookie } = await import("@tanstack/react-start/server");
  const value = getCookie(SSO_COOKIE);
  setCookie(SSO_COOKIE, "", {
    path: "/",
    httpOnly: true,
    secure: await viaHttps(),
    sameSite: "lax",
    maxAge: 0,
  });
  if (!value) return null;
  const [payload, mac] = value.split(".");
  if (!payload || !mac) return null;
  const a = Buffer.from(mac);
  const b = Buffer.from(sign("sso", payload));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString()) as {
      state: string;
      nonce: string;
      verifier: string;
      test?: string;
      exp: number;
    };
    return data.exp > Date.now()
      ? {
          state: data.state,
          nonce: data.nonce,
          verifier: data.verifier,
          ...(typeof data.test === "string" ? { test: data.test } : {}),
        }
      : null;
  } catch {
    return null;
  }
}

export async function clearSession(): Promise<void> {
  const { setCookie } = await import("@tanstack/react-start/server");
  setCookie(COOKIE, "", {
    path: "/",
    httpOnly: true,
    secure: await viaHttps(),
    sameSite: "lax",
    maxAge: 0,
  });
  setCookie(OLD_COOKIE, "", {
    path: "/",
    httpOnly: true,
    secure: await viaHttps(),
    sameSite: "lax",
    maxAge: 0,
  });
}
