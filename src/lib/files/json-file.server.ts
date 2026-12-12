import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Reading and writing PortBee's JSON data files, the same safe way everywhere (audit C-1, C-2):
 *
 * - A file that doesn't exist reads as the fallback (a fresh install). A file that exists but
 *   can't be read or parsed is an error, never "empty": treating a broken file as empty and then
 *   saving would wipe everything in it.
 * - Writes go to a temporary file with a unique name, then replace the file in one step, so a crash
 *   or power cut mid-write leaves the old file whole.
 * - Changes to one file run one at a time (read, change, write), so two saves at the same moment
 *   can't overwrite each other.
 */

export class DataFileError extends Error {}

const relative = (file: string) => path.relative(process.cwd(), file) || file;

function unreadable(file: string, why: string): DataFileError {
  if (why === "EACCES" || why === "EPERM")
    return new DataFileError(
      `${relative(file)} can't be read: it belongs to another user, usually root after PortBee was started once with sudo. Give the data folder back to the user that runs PortBee (from the PortBee folder: sudo chown -R "$USER": data), then restart PortBee without sudo.`,
    );
  return new DataFileError(
    `${relative(file)} can't be read (${why}). PortBee left it as it is, so nothing in it is lost: fix it or put back a copy, then try again.`,
  );
}

/**
 * Files read lately, by path: their text and what the file looked like then. A file whose size and
 * change time (and inode) are the same is not read from disk again: users.json and roles.json are
 * read several times for every request (audit E-1). Each read still parses its own copy, so a
 * caller that changes what it got can't change what the next caller gets.
 */
const recent = new Map<string, { text: string; mtimeMs: number; size: number; ino: number }>();
const MAX_CACHED_BYTES = 2 * 1024 * 1024;

/** The file's JSON, or `fallback()` when the file doesn't exist. Throws DataFileError otherwise. */
export async function readJsonFile<T>(file: string, fallback: () => T): Promise<T> {
  const key = path.resolve(file);
  let text: string;
  try {
    const info = await stat(key);
    const known = recent.get(key);
    if (
      known &&
      known.mtimeMs === info.mtimeMs &&
      known.size === info.size &&
      known.ino === info.ino
    ) {
      text = known.text;
    } else {
      text = await readFile(key, "utf8");
      if (text.length <= MAX_CACHED_BYTES)
        recent.set(key, { text, mtimeMs: info.mtimeMs, size: info.size, ino: info.ino });
      else recent.delete(key);
    }
  } catch (err) {
    recent.delete(key);
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return fallback();
    throw unreadable(file, (err as NodeJS.ErrnoException).code ?? "read error");
  }
  if (!text.trim()) throw unreadable(file, "it is empty");
  try {
    return JSON.parse(text) as T;
  } catch {
    throw unreadable(file, "it isn't valid JSON");
  }
}

let counter = 0;

/** Writes the file in one step: a uniquely named temporary file, then a rename over the old one. */
export async function writeJsonFile(
  file: string,
  value: unknown,
  options: { mode?: number; pretty?: boolean } = {},
): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  counter = (counter + 1) % 1_000_000;
  const temp = `${file}.${process.pid}-${counter}-${randomBytes(3).toString("hex")}.tmp`;
  const text =
    options.pretty === false ? JSON.stringify(value) : `${JSON.stringify(value, null, 2)}\n`;
  try {
    await writeFile(temp, text, { mode: options.mode ?? 0o600 });
    await rename(temp, file);
    // A new file (new inode): the next read sees it, whatever the clock's resolution.
    recent.delete(path.resolve(file));
  } catch (err) {
    await rm(temp, { force: true });
    throw err;
  }
}

const queues = new Map<string, Promise<unknown>>();

/** Runs `work` once every earlier piece of work on the same file has finished. */
export function withFileLock<T>(file: string, work: () => Promise<T>): Promise<T> {
  const key = path.resolve(file);
  const before = queues.get(key) ?? Promise.resolve();
  const run = before.then(work, work);
  const settled = run.catch(() => undefined);
  queues.set(key, settled);
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  return run;
}

/**
 * Reads the file, lets `change` make the new value, and writes it, with no other change to the
 * same file in between. Returns what was written.
 */
export function updateJsonFile<T>(
  file: string,
  fallback: () => T,
  change: (current: T) => T | Promise<T>,
  options: { mode?: number; pretty?: boolean } = {},
): Promise<T> {
  return withFileLock(file, async () => {
    const next = await change(await readJsonFile(file, fallback));
    await writeJsonFile(file, next, options);
    return next;
  });
}
