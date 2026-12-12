import { mkdir, readdir, readFile, rm, rmdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { VersionInfo } from "./types.ts";
import {
  BACKUPS,
  backupsOnStorage,
  forgetListing,
  remoteBackupKeys,
  remoteDelete,
  remoteRead,
  sendSoon,
} from "../storage/files.server.ts";
import { modeOf } from "../storage/settings.server.ts";

/**
 * Where config backups are kept: one folder per backup run, named with the date and time it
 * started (server time), holding one file per device backed up in that run.
 *
 *   data/backups/config/2026-11-03_08-32-05/core-1_10.0.0.1.txt
 *   data/backups/config/2026-11-03_08-32-05/.meta/core-1_10.0.0.1.json   (when, who, fingerprint)
 *   data/backups/status/10.0.0.1.json                                     (the device's last result)
 *
 * A copy's id is its run folder's name. A device is found in a folder by the IP at the end of its
 * file name, so renaming a device keeps its history.
 *
 * With backups on storage (Remote, see storage/), this folder is the outbox: new copies
 * are written here, sent, and removed once storage has them. The copies listed and read are then
 * the ones here and the ones on storage together, in the same layout. Status files always stay here.
 */
export const configDir = () => path.join(process.cwd(), "data", "backups", "config");
const statusDir = () => path.join(process.cwd(), "data", "backups", "status");
const META = ".meta";

const RUN_ID = /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(?:_\d+)?$/;
export const isRunId = (id: string) => RUN_ID.test(id);

/** Safe in file names everywhere; IPv6 colons are not allowed on Windows. */
const safe = (text: string) => text.replace(/[^0-9A-Za-z.-]+/g, "_");
/** The IP as it ends a file name. It never contains "_", which separates it from the device name. */
export const safeIp = (ip: string) => ip.replace(/[^0-9A-Za-z.-]+/g, "-");
const ipEnding = (ip: string) => `_${safeIp(ip)}`;

export type CopyMeta = Omit<VersionInfo, "id"> & { hash: string; name: string; ip: string };
type Status = { at: string; ok: boolean; error: string | null; name: string; ip: string };

const pad = (n: number) => String(n).padStart(2, "0");
/** "2026-11-03_08-32-05" in the server's time. */
function stamp(at: Date) {
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}_${pad(at.getHours())}-${pad(at.getMinutes())}-${pad(at.getSeconds())}`;
}

/** Makes the folder for a run that started at `at`, and returns its name. */
export async function newRunFolder(at: Date): Promise<string> {
  await ready();
  const base = stamp(at);
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}_${n}`;
    try {
      await mkdir(path.join(configDir(), id), { recursive: false });
      return id;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") continue;
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        await mkdir(configDir(), { recursive: true });
        n--;
        continue;
      }
      throw err;
    }
  }
}

async function runFolders(): Promise<string[]> {
  try {
    return (await readdir(configDir())).filter(isRunId).sort();
  } catch {
    return [];
  }
}

/** The file name (without .txt) of the device's copy in a run folder here, or null. */
async function findIn(id: string, ip: string): Promise<string | null> {
  try {
    const file = (await readdir(path.join(configDir(), id))).find((name) =>
      name.endsWith(`${ipEnding(ip)}.txt`),
    );
    return file ? file.slice(0, -4) : null;
  } catch {
    return null;
  }
}

/** The map below, built once per storage listing (audit E-7), not once per version looked up. */
let storageRuns: { keys: string[]; runs: Map<string, string[]> } | null = null;

/** Run id → the copies (file names without .txt) on storage. null when not browsing from storage, or it can't be read. */
async function onStorage(): Promise<Map<string, string[]> | null> {
  if (!(await backupsOnStorage())) return null;
  const keys = await remoteBackupKeys();
  if (!keys) return null;
  if (storageRuns?.keys === keys) return storageRuns.runs;
  const runs = new Map<string, string[]>();
  for (const key of keys) {
    const match = key.match(/^config\/([^/]+)\/([^/]+)\.txt$/);
    if (!match || !isRunId(match[1])) continue;
    const list = runs.get(match[1]);
    if (list) list.push(match[2]);
    else runs.set(match[1], [match[2]]);
  }
  storageRuns = { keys, runs };
  return runs;
}

/** The device's copy in a run on storage (file name without .txt), or null. */
async function findOnStorage(id: string, ip: string): Promise<string | null> {
  return (await onStorage())?.get(id)?.find((base) => base.endsWith(ipEnding(ip))) ?? null;
}

/**
 * Every device's copies, oldest first, read in one pass: safe IP → run ids. With backups on
 * storage, the ones there are included, unless `hereOnly`.
 */
export async function allCopies(hereOnly = false): Promise<Map<string, string[]>> {
  await ready();
  const out = new Map([...(await localCopies())].map(([ip, ids]) => [ip, [...ids]]));
  const remote = hereOnly ? null : await onStorage();
  if (remote) {
    for (const [id, bases] of remote) {
      for (const base of bases) {
        const ipPart = base.slice(base.lastIndexOf("_") + 1);
        const ids = out.get(ipPart) ?? [];
        if (!ids.includes(id)) out.set(ipPart, [...ids, id]);
      }
    }
    for (const [ip, ids] of out) out.set(ip, ids.sort());
  }
  return out;
}

/**
 * The copies here, by device: listed once and kept until copies here change (audit E-4), so the
 * Status page doesn't list every run folder on each load. Also read again when the folder itself
 * changes (a run added or removed some other way) and every 5 minutes, in case files were changed
 * by hand.
 */
let localCache: {
  generation: number;
  folder: string;
  at: number;
  map: Map<string, string[]>;
} | null = null;
let generation = 0;
/** Copies here were added or removed. */
export function localCopiesChanged() {
  generation++;
}

async function localCopies(): Promise<Map<string, string[]>> {
  let folder = "none";
  try {
    const info = await stat(configDir());
    folder = `${configDir()}:${info.ino}:${info.mtimeMs}`;
  } catch {
    // No backups yet.
  }
  if (
    localCache &&
    localCache.generation === generation &&
    localCache.folder === folder &&
    Date.now() - localCache.at < 300_000
  )
    return localCache.map;
  const started = generation;
  const out = new Map<string, string[]>();
  for (const id of await runFolders()) {
    let files: string[];
    try {
      files = await readdir(path.join(configDir(), id));
    } catch {
      continue;
    }
    for (const file of files) {
      if (!file.endsWith(".txt")) continue;
      const ipPart = file.slice(file.lastIndexOf("_") + 1, -4);
      const list = out.get(ipPart);
      if (list) list.push(id);
      else out.set(ipPart, [id]);
    }
  }
  // Kept only if nothing changed while listing.
  if (started === generation) localCache = { generation, folder, at: Date.now(), map: out };
  return out;
}

/** The run ids that hold a copy of this device, oldest first. */
export async function copyIds(ip: string): Promise<string[]> {
  return (await allCopies()).get(safeIp(ip)) ?? [];
}

export async function readCopy(ip: string, id: string): Promise<string | null> {
  await ready();
  if (!isRunId(id)) return null;
  const base = await findIn(id, ip);
  const { decryptBackup } = await import("./encryption.server.ts");
  if (base) {
    let data: Buffer | null = null;
    try {
      data = await readFile(path.join(configDir(), id, `${base}.txt`));
    } catch {
      // Sent to storage meanwhile: read it there.
    }
    // Encrypted or not, whatever the setting is now (S-18).
    if (data) return (await decryptBackup(data)).toString("utf8");
  }
  const remote = await findOnStorage(id, ip);
  if (!remote) return null;
  const data = await remoteRead(`${BACKUPS}config/${id}/${remote}.txt`);
  return data ? (await decryptBackup(data)).toString("utf8") : null;
}

export async function readCopyMeta(ip: string, id: string): Promise<CopyMeta | null> {
  await ready();
  if (!isRunId(id)) return null;
  const base = await findIn(id, ip);
  if (base) {
    try {
      return JSON.parse(
        await readFile(path.join(configDir(), id, META, `${base}.json`), "utf8"),
      ) as CopyMeta;
    } catch {
      // Sent to storage meanwhile: read it there.
    }
  }
  const remote = await findOnStorage(id, ip);
  if (!remote) return null;
  const data = await remoteRead(`${BACKUPS}config/${id}/${META}/${remote}.json`);
  try {
    return data ? (JSON.parse(data.toString("utf8")) as CopyMeta) : null;
  } catch {
    return null;
  }
}

/** Saves a device's copy in a run folder. Returns the path of the text file. */
export async function writeCopy(id: string, meta: CopyMeta, text: string): Promise<string> {
  const base = `${safe(meta.name) || "device"}${ipEnding(meta.ip)}`;
  const dir = path.join(configDir(), id);
  await mkdir(path.join(dir, META), { recursive: true });
  const file = path.join(dir, `${base}.txt`);
  // Encrypted here when chosen (S-18); the details file holds no secrets and stays readable.
  const { encryptWhere } = await import("./settings.server.ts");
  const { encryptBackup } = await import("./encryption.server.ts");
  const plain = Buffer.from(text, "utf8");
  await writeFile(file, (await encryptWhere()).here ? await encryptBackup(plain) : plain, {
    mode: 0o600,
  });
  await writeFile(path.join(dir, META, `${base}.json`), JSON.stringify(meta), { mode: 0o600 });
  localCopiesChanged();
  // On storage too ("both"), or only there (Remote): send it soon.
  markBackupsChanged();
  sendSoon();
  return file;
}

/** Copies were written here since the last send. */
let changed = true;
export function markBackupsChanged() {
  changed = true;
}
export function backupsChanged(clear = false): boolean {
  const was = changed;
  if (clear) changed = false;
  return was;
}

/**
 * Removes a device's copy, and the run folder once nothing is left in it.
 * - "everywhere" (deleting a copy by hand): here, and on storage when backups are kept there.
 * - "browsing" (the copies-per-device limit): where copies are browsed from, so with "both"
 *   storage keeps its own longer history, and with Remote it is storage.
 * - "here": this server only (this server's retention period).
 */
export async function deleteCopy(
  ip: string,
  id: string,
  scope: "everywhere" | "browsing" | "here" = "everywhere",
): Promise<void> {
  await ready();
  if (!isRunId(id)) return;
  const base = await findIn(id, ip);
  if (base) {
    const dir = path.join(configDir(), id);
    await rm(path.join(dir, `${base}.txt`), { force: true });
    await rm(path.join(dir, META, `${base}.json`), { force: true });
    await rmdir(path.join(dir, META)).catch(() => undefined);
    await rmdir(dir).catch(() => undefined);
    localCopiesChanged();
  }
  if (scope === "here") return;
  const mode = await modeOf("backups");
  if (mode === "local" || (scope === "browsing" && mode !== "remote")) return;
  // On storage, find it by listing (it may be named differently there, e.g. after a rename).
  forgetListing();
  const keys = await (await import("../storage/files.server.ts")).remoteBackupKeys();
  const remote = keys?.find(
    (key) =>
      key.startsWith(`config/${id}/`) &&
      key.endsWith(`${ipEnding(ip)}.txt`) &&
      !key.includes(`/${META}/`),
  );
  if (!remote) return;
  const name = remote.slice(`config/${id}/`.length, -4);
  await remoteDelete(`${BACKUPS}config/${id}/${name}.txt`);
  await remoteDelete(`${BACKUPS}config/${id}/${META}/${name}.json`);
}

export async function writeStatus(ip: string, status: Status): Promise<void> {
  await mkdir(statusDir(), { recursive: true });
  await writeFile(path.join(statusDir(), `${safeIp(ip)}.json`), JSON.stringify(status), {
    mode: 0o600,
  });
}

export async function readStatus(ip: string): Promise<Status | null> {
  await ready();
  try {
    return JSON.parse(
      await readFile(path.join(statusDir(), `${safeIp(ip)}.json`), "utf8"),
    ) as Status;
  } catch {
    return null;
  }
}

// ---- Moving backups saved before run folders ---------------------------------------------

let moving: Promise<void> | null = null;

/** Waits for the one-time move of older backups into run folders. */
function ready(): Promise<void> {
  moving ??= moveOldLayout().catch((err: unknown) => {
    moving = null;
    console.error(
      "[backups] could not move older backups into dated folders:",
      err instanceof Error ? err.message : err,
    );
  });
  return moving;
}

/**
 * Before run folders, each device had its own folder (named after its IP) with one file per
 * version and its status.json. Each version moves into the run folder for the second it was
 * taken, so devices backed up together end up together. Nothing is lost if this stops halfway:
 * whatever was not moved yet is moved on the next start.
 */
async function moveOldLayout(): Promise<void> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(configDir(), { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || isRunId(entry.name) || entry.name.startsWith(".")) continue;
    const old = path.join(configDir(), entry.name);
    const files = await readdir(old);
    let status: Status | null = null;
    try {
      status = JSON.parse(await readFile(path.join(old, "status.json"), "utf8")) as Status;
    } catch {
      // No status yet.
    }
    for (const file of files.filter((name) => name.endsWith(".txt"))) {
      const version = file.slice(0, -4);
      let info: Partial<CopyMeta> = {};
      try {
        info = JSON.parse(
          await readFile(path.join(old, `${version}.json`), "utf8"),
        ) as Partial<CopyMeta>;
      } catch {
        // A copy without its details: keep it, with what the file name tells.
      }
      const at = info.at ?? version.replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, "T$1:$2:$3.$4Z");
      const taken = new Date(at);
      if (Number.isNaN(taken.getTime())) continue;
      const id = stamp(taken);
      const ip = status?.ip ?? info.ip ?? entry.name;
      const name = status?.name ?? info.name ?? ip;
      const text = await readFile(path.join(old, file), "utf8");
      await mkdir(path.join(configDir(), id), { recursive: true });
      await writeCopy(
        id,
        {
          at,
          refreshedAt: info.refreshedAt ?? null,
          by: info.by ?? null,
          how: info.how ?? "manual",
          commands: info.commands ?? [],
          bytes: info.bytes ?? Buffer.byteLength(text),
          vendor: info.vendor ?? "cisco",
          changed: null,
          hash: info.hash ?? "",
          name,
          ip,
        },
        text,
      );
      await rm(path.join(old, file), { force: true });
      await rm(path.join(old, `${version}.json`), { force: true });
    }
    if (status) await writeStatus(status.ip, status);
    await rm(path.join(old, "status.json"), { force: true });
    // Only an emptied folder is removed; anything unexpected left in it stays.
    await rmdir(old).catch(() => undefined);
  }
}
