import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { open, seal } from "../crypto/secret-box.server.ts";

/**
 * Personal logins for buttons that let each person use their own device login. Each PortBee
 * user's login is saved per button, with the password encrypted, the first time they type it (or
 * when the maker sets theirs in the button form). Only that user's runs ever use it, and the
 * password never goes back to any page. Kept in data/button-logins.json:
 *   { "<portbee user>": { "<button id>": { username, password (encrypted), saved } } }
 */
type Saved = { username: string; password: string; saved: string };
type Store = Record<string, Record<string, Saved>>;

const file = () => path.join(process.cwd(), "data", "button-logins.json");

async function load(): Promise<Store> {
  try {
    const parsed = JSON.parse(await readFile(file(), "utf8")) as Store;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// One change at a time, so two people saving at once don't lose each other's login.
let queue: Promise<unknown> = Promise.resolve();
function change(edit: (store: Store) => void): Promise<void> {
  const run = queue.then(async () => {
    const store = await load();
    edit(store);
    await mkdir(path.dirname(file()), { recursive: true });
    const temp = `${file()}.${process.pid}.tmp`;
    await writeFile(temp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
    await rename(temp, file());
  });
  queue = run.catch(() => undefined);
  return run;
}

/** `user`'s saved login for a button, decrypted, or null. */
export async function myLogin(
  user: string,
  buttonId: string,
): Promise<{ username: string; password: string } | null> {
  const saved = (await load())[user]?.[buttonId];
  if (!saved) return null;
  try {
    return { username: saved.username, password: open(saved.password) };
  } catch {
    // Encrypted with a key this server no longer has: as good as not saved.
    return null;
  }
}

/** The usernames `user` has saved, by button id (no passwords). */
export async function myLoginNames(user: string): Promise<Record<string, string>> {
  const mine = (await load())[user] ?? {};
  return Object.fromEntries(Object.entries(mine).map(([id, saved]) => [id, saved.username]));
}

/** Saves `user`'s login for a button. An empty password keeps the one saved before (a new username only). */
export async function rememberMyLogin(
  user: string,
  buttonId: string,
  login: { username: string; password: string },
): Promise<void> {
  const username = login.username.trim();
  if (!username) throw new Error("Type your device username.");
  if (username.length > 80) throw new Error("That username is too long.");
  const before = (await load())[user]?.[buttonId];
  if (!login.password && !before) throw new Error("Type your device password.");
  await change((store) => {
    store[user] ??= {};
    store[user][buttonId] = {
      username,
      password: login.password ? seal(login.password) : before!.password,
      saved: new Date().toISOString(),
    };
  });
}

/** Moves an already-encrypted password in as `user`'s login (a button switched from one shared login to one each). */
export async function adoptLogin(
  user: string,
  buttonId: string,
  login: { username: string; password: string },
): Promise<void> {
  await change((store) => {
    store[user] ??= {};
    store[user][buttonId] = {
      username: login.username,
      password: login.password,
      saved: new Date().toISOString(),
    };
  });
}

export async function forgetMyLogin(user: string, buttonId: string): Promise<void> {
  await change((store) => {
    if (store[user]) delete store[user][buttonId];
    if (store[user] && !Object.keys(store[user]).length) delete store[user];
  });
}

/** Removes everyone's login for a deleted button. */
export async function forgetButton(buttonId: string): Promise<void> {
  await change((store) => {
    for (const user of Object.keys(store)) {
      delete store[user][buttonId];
      if (!Object.keys(store[user]).length) delete store[user];
    }
  });
}

/** Removes a deleted user's logins. */
export async function forgetUser(user: string): Promise<void> {
  await change((store) => {
    delete store[user];
  });
}
