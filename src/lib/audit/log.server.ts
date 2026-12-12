import { createReadStream } from "node:fs";
import {
  appendFile,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createInterface } from "node:readline";
import path from "node:path";
import { COMMUNITY_AUDIT_DAYS, FEATURES } from "../edition.ts";
import { hasFeature } from "../license/store.server.ts";
import type { AuditEntry } from "./types.ts";

/**
 * The audit log: one JSON line per event in data/audit.log. Events are written in every edition.
 * Without a license that includes the audit log, only the last COMMUNITY_AUDIT_DAYS days can be
 * seen or exported (see auditCutoff); older entries stay on disk and show again with a license.
 * When the file passes 5 MB it is
 * renamed with the date and a new one starts. Lines are only ever removed by the retention period
 * (Settings → Audit log), which is off unless someone sets it; that removal is itself logged.
 */
const dir = () => path.join(process.cwd(), "data");
const current = () => path.join(dir(), "audit.log");
const ROTATE_BYTES = 5 * 1024 * 1024;

export async function audit(
  action: string,
  detail = "",
  who?: { user?: string | null; address?: string | null },
) {
  try {
    const entry: AuditEntry = {
      at: new Date().toISOString(),
      user: who?.user !== undefined ? who.user : await signedIn(),
      address: who?.address !== undefined ? who.address : await address(),
      action,
      detail: detail.slice(0, 2000),
    };
    await mkdir(dir(), { recursive: true });
    try {
      if ((await stat(current())).size > ROTATE_BYTES) {
        await rename(current(), path.join(dir(), `audit-${entry.at.replace(/[:.]/g, "-")}.log`));
      }
    } catch {
      // No log yet.
    }
    await appendFile(current(), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  } catch (err) {
    // The audit log must never break the action it records.
    console.error("[audit] could not write:", err instanceof Error ? err.message : err);
  }
}

/**
 * The audit log's lines, newest first: the files here, then (with Remote) the chunks on storage.
 * Files are read backwards a block at a time, so a search that finds enough entries stops without
 * reading the rest (audit E-8).
 */
async function* linesNewestFirst(): AsyncGenerator<string> {
  for (const file of (await listFiles()).reverse()) yield* fileLinesBackwards(file);
  for (const key of (await chunksOnStorage()).reverse()) {
    const { remoteRead } = await import("../storage/files.server.ts");
    const data = await remoteRead(key);
    if (data) yield* data.toString("utf8").split("\n").filter(Boolean).reverse();
  }
}

/** A file's lines, last first, read from the end in blocks. */
async function* fileLinesBackwards(file: string): AsyncGenerator<string> {
  let handle: import("node:fs/promises").FileHandle;
  try {
    handle = await open(file, "r");
  } catch {
    return; // removed meanwhile (rotated or pruned)
  }
  try {
    let pos = (await handle.stat()).size;
    let rest = Buffer.alloc(0);
    while (pos > 0) {
      const size = Math.min(64 * 1024, pos);
      pos -= size;
      const block = Buffer.alloc(size);
      await handle.read(block, 0, size, pos);
      const data = rest.length ? Buffer.concat([block, rest]) : block;
      // Split on the newline byte: never inside a UTF-8 character.
      let end = data.length;
      for (let i = data.length - 1; i >= 0; i--) {
        if (data[i] !== 10) continue;
        if (end > i + 1) yield data.subarray(i + 1, end).toString("utf8");
        end = i;
      }
      rest = Buffer.from(data.subarray(0, end));
    }
    if (rest.length) yield rest.toString("utf8");
  } finally {
    await handle.close();
  }
}

/** Every line, oldest first, without holding the log in memory: storage chunks (older), then the files here. */
async function* linesOldestFirst(): AsyncGenerator<string> {
  for (const key of await chunksOnStorage()) {
    const { remoteRead } = await import("../storage/files.server.ts");
    const data = await remoteRead(key);
    if (data) yield* data.toString("utf8").split("\n").filter(Boolean);
  }
  for (const file of await listFiles()) {
    let lines: ReturnType<typeof createInterface>;
    try {
      await stat(file);
      lines = createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Infinity });
    } catch {
      continue;
    }
    try {
      for await (const line of lines) if (line) yield line;
    } catch {
      // removed while reading
    }
  }
}

/** With the audit log on storage (Remote): its chunks there, oldest first. */
async function chunksOnStorage(): Promise<string[]> {
  const { modeOf } = await import("../storage/settings.server.ts");
  if ((await modeOf("audit")) !== "remote") return [];
  const { remoteAuditKeys } = await import("../storage/files.server.ts");
  return (await remoteAuditKeys()) ?? [];
}

/**
 * The oldest time that can be seen: null with a license that includes the audit log (the whole
 * history), otherwise COMMUNITY_AUDIT_DAYS days ago.
 */
export async function auditCutoff(now = new Date()): Promise<Date | null> {
  if (await hasFeature(FEATURES.audit, now)) return null;
  return new Date(now.getTime() - COMMUNITY_AUDIT_DAYS * 24 * 60 * 60 * 1000);
}

/** True when the entry is from before `since` (a line without a readable date is kept). */
function olderThan(entry: AuditEntry, since: Date | null): boolean {
  if (!since) return false;
  const at = Date.parse(entry.at);
  return !Number.isNaN(at) && at < since.getTime();
}

/**
 * Newest first. `query` matches user, action, detail or address (any case). With `since`, entries
 * from before it are left out.
 */
export async function readAudit(
  query = "",
  limit = 500,
  since: Date | null = null,
): Promise<{ entries: AuditEntry[]; more: boolean }> {
  const needle = query.trim().toLowerCase();
  const entries: AuditEntry[] = [];
  for await (const line of linesNewestFirst()) {
    let entry: AuditEntry;
    try {
      entry = JSON.parse(line) as AuditEntry;
    } catch {
      continue;
    }
    if (olderThan(entry, since)) continue;
    if (
      needle &&
      !`${entry.user ?? ""} ${entry.action} ${entry.detail} ${entry.address ?? ""}`
        .toLowerCase()
        .includes(needle)
    )
      continue;
    if (entries.length === limit) return { entries, more: true };
    entries.push(entry);
  }
  return { entries, more: false };
}

/**
 * Every entry, oldest first, as CSV rows (header first), one at a time (audit E-8). With `since`,
 * entries from before it are left out.
 */
export async function* auditCsvRows(since: Date | null = null): AsyncGenerator<string> {
  yield "time,user,address,action,detail\n";
  for await (const line of linesOldestFirst()) {
    try {
      const e = JSON.parse(line) as AuditEntry;
      if (olderThan(e, since)) continue;
      yield `${[e.at, e.user ?? "", e.address ?? "", e.action, e.detail].map(csv).join(",")}\n`;
    } catch {
      // skip a damaged line
    }
  }
}

/** Every entry, oldest first, as CSV (all at once; the download streams auditCsvRows instead). */
export async function auditCsv(): Promise<string> {
  let out = "";
  for await (const row of auditCsvRows()) out += row;
  return out;
}

/** Older rotated files first, the current file last. */
export async function listFiles(): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(dir());
  } catch {
    return [];
  }
  const rotated = names.filter((name) => /^audit-.+\.log$/.test(name)).sort();
  const files = rotated.map((name) => path.join(dir(), name));
  if (names.includes("audit.log")) files.push(current());
  return files;
}

/**
 * One CSV cell. A leading = + - @ (or a tab or carriage return) would run as a formula when a
 * spreadsheet opens the file, and entries hold text from outside (a username typed at a failed
 * sign-in, device and button names, SSO claims): such a value gets a ' in front (audit S-27).
 */
function csv(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

async function signedIn(): Promise<string | null> {
  try {
    const { currentUser } = await import("../gate/session.server.ts");
    return await currentUser();
  } catch {
    return null; // not inside a request (e.g. a scheduled backup)
  }
}

async function address(): Promise<string | null> {
  try {
    const { clientAddress } = await import("../gate/session.server.ts");
    return await clientAddress();
  } catch {
    return null;
  }
}

/**
 * Removes entries from before `cutoff`, and files left empty. With `dryRun` it only counts them.
 * Lines that can't be read are kept: nothing is deleted without a date to judge it by.
 */
export async function pruneAudit(cutoff: Date, dryRun = false): Promise<number> {
  // The current file keeps receiving entries, so it is never rewritten (audit C-6): an entry
  // written between reading it and swapping in the pruned copy would be lost. When it holds
  // entries to remove, it is first set aside as a dated file (new entries start a fresh one), and
  // that file is pruned instead.
  if (!dryRun && (await hasEntriesBefore(current(), cutoff))) await rotateForSending();
  let removed = 0;
  for (const file of await listFiles()) {
    if (!dryRun && file === current()) continue;
    const lines = (await readFile(file, "utf8")).split("\n").filter(Boolean);
    const kept = lines.filter((line) => {
      try {
        const at = Date.parse((JSON.parse(line) as AuditEntry).at);
        return Number.isNaN(at) || at >= cutoff.getTime();
      } catch {
        return true;
      }
    });
    const gone = lines.length - kept.length;
    removed += gone;
    if (dryRun || gone === 0) continue;
    if (kept.length === 0 && file !== current()) {
      await rm(file, { force: true });
      continue;
    }
    // Written beside it and swapped in, so a crash never leaves half a file.
    const temp = `${file}.tmp`;
    await writeFile(temp, kept.length ? `${kept.join("\n")}\n` : "", { mode: 0o600 });
    await rename(temp, file);
  }
  return removed;
}

async function hasEntriesBefore(file: string, cutoff: Date): Promise<boolean> {
  try {
    return (await readFile(file, "utf8")).split("\n").some((line) => {
      try {
        return Date.parse((JSON.parse(line) as AuditEntry).at) < cutoff.getTime();
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

/**
 * Starts a new current file, so the one so far can be sent to storage and removed here without
 * losing entries written meanwhile. Nothing happens when the current file is empty or missing.
 */
export async function rotateForSending(): Promise<void> {
  try {
    if ((await stat(current())).size === 0) return;
  } catch {
    return;
  }
  await rename(
    current(),
    path.join(dir(), `audit-${new Date().toISOString().replace(/[:.]/g, "-")}.log`),
  );
}

/** True for the current file (data/audit.log), which keeps receiving entries. */
export function isCurrentFile(file: string): boolean {
  return file === current();
}
