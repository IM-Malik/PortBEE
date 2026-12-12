import { asWanted } from "../backups/encryption.server.ts";
import { encryptWhere } from "../backups/settings.server.ts";
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AuditEntry } from "../audit/types.ts";
import type { Backend } from "./backend.server.ts";
import { AUDIT, BACKUPS, forgetListing, onSendSoon, storage } from "./files.server.ts";
import {
  noteSendRun,
  placeFor,
  readStored,
  storageLicensed,
  updateStored,
  type AuditCursor,
  type DataKind,
} from "./settings.server.ts";
import type { SyncState } from "./types.ts";

/**
 * Sending to storage, and bringing data back from it. Runs a few seconds after new backups, every
 * 2 minutes, and when asked (Sync now). One run at a time.
 *
 * Backups: files here that storage does not have are sent. With Remote, files storage has
 * are then removed here. Audit log: entries newer than the last one sent go up as one chunk.
 * With Remote, the current file is closed first and files fully sent are removed here.
 * Leaving Remote brings everything back here first.
 */

const configDir = () => path.join(process.cwd(), "data", "backups", "config");
const auditDir = () => path.join(process.cwd(), "data");
const CHUNK_LINES = 5000;

export type SendResult = SyncState;

let running: Promise<SendResult> | null = null;

export function sendNow(): Promise<SendResult> {
  running ??= send().finally(() => {
    running = null;
  });
  return running;
}

/** Backup files here, relative to data/backups: config/<run>/<file> and config/<run>/.meta/<file>. */
async function localBackupKeys(): Promise<string[]> {
  const out: string[] = [];
  let runs: string[];
  try {
    runs = await readdir(configDir());
  } catch {
    return [];
  }
  for (const run of runs.sort()) {
    if (!/^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(?:_\d+)?$/.test(run)) continue;
    let files: string[];
    try {
      files = await readdir(path.join(configDir(), run));
    } catch {
      continue;
    }
    for (const name of files) if (name.endsWith(".txt")) out.push(`config/${run}/${name}`);
    try {
      for (const name of await readdir(path.join(configDir(), run, ".meta")))
        if (name.endsWith(".json")) out.push(`config/${run}/.meta/${name}`);
    } catch {
      // No details folder.
    }
  }
  return out;
}

const localFile = (key: string) =>
  path.join(configDir(), ...key.slice("config/".length).split("/"));

async function removeLocalBackup(key: string) {
  const file = localFile(key);
  await rm(file, { force: true });
  (await import("../backups/copies.server.ts")).localCopiesChanged();
  // Empty .meta and run folders go too.
  for (let dir = path.dirname(file); dir.length > configDir().length; dir = path.dirname(dir)) {
    try {
      await rmdir(dir);
    } catch {
      break;
    }
  }
}

/** The mode backups were last sent with: walking them again is only needed after a change (E-3). */
let sentMode: string | null = null;

async function sendBackups(
  backend: Backend,
  mode: "both" | "remote",
  place: string,
  previousPending: number,
): Promise<{ sent: number; pending: number }> {
  const { backupsChanged, markBackupsChanged } = await import("../backups/copies.server.ts");
  // Nothing new since the last send, nothing left over, same storage and mode: no need to walk every folder (E-3).
  const where = `${process.cwd()}|${place}|${mode}`;
  if (!backupsChanged(true) && !previousPending && sentMode === where)
    return { sent: 0, pending: 0 };
  try {
    const done = await sendBackupsNow(backend, mode);
    sentMode = where;
    return done;
  } catch (err) {
    markBackupsChanged(); // try the whole walk again next time
    throw err;
  }
}

async function sendBackupsNow(
  backend: Backend,
  mode: "both" | "remote",
): Promise<{ sent: number; pending: number }> {
  const here = await localBackupKeys();
  if (!here.length) return { sent: 0, pending: 0 };
  const there = new Set((await backend.list(BACKUPS)).map((key) => key.slice(BACKUPS.length)));
  let sent = 0;
  // The details go before the copy, so a copy on storage always has its details.
  const ordered = [
    ...here.filter((key) => key.includes("/.meta/")),
    ...here.filter((key) => !key.includes("/.meta/")),
  ];
  for (const key of ordered) {
    if (there.has(key)) continue;
    let data: Buffer;
    try {
      data = await readFile(localFile(key));
    } catch {
      continue; // removed meanwhile
    }
    // A copy goes to storage encrypted or not as chosen (S-18), however it is kept here.
    if (key.endsWith(".txt")) data = await asWanted(data, (await encryptWhere()).storage);
    await backend.put(`${BACKUPS}${key}`, data);
    there.add(key);
    if (key.endsWith(".txt")) sent += 1;
  }
  if (mode === "remote") {
    // Storage has them all now (anything that failed threw above): remove them here.
    for (const key of here) if (there.has(key)) await removeLocalBackup(key);
  }
  forgetListing();
  const pending = (await localBackupKeys()).filter(
    (key) => key.endsWith(".txt") && !there.has(key),
  ).length;
  return { sent, pending: mode === "remote" ? pending : 0 };
}

/** Leaving Remote: every backup file on storage that is not here is copied back. */
async function pullBackups(backend: Backend): Promise<number> {
  let pulled = 0;
  const here = new Set(await localBackupKeys());
  for (const full of await backend.list(BACKUPS)) {
    const key = full.slice(BACKUPS.length);
    if (here.has(key) || !/^config\/[^/]+\/(\.meta\/)?[^/]+\.(txt|json)$/.test(key)) continue;
    let data = await backend.get(full);
    if (!data) continue;
    // Kept here encrypted or not as chosen for here (S-18).
    if (key.endsWith(".txt")) data = await asWanted(data, (await encryptWhere()).here);
    const file = localFile(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data, { mode: 0o600 });
    const copies = await import("../backups/copies.server.ts");
    copies.localCopiesChanged();
    copies.markBackupsChanged();
    if (key.endsWith(".txt")) pulled += 1;
  }
  return pulled;
}

// ---- Audit log ----------------------------------------------------------------------------------

type Line = { text: string; at: string; file: string };

/** Every audit entry here, oldest first, with the file it is in. Lines without a date have at "". */
async function localAudit(): Promise<Line[]> {
  const { listFiles } = await import("../audit/log.server.ts");
  const out: Line[] = [];
  for (const file of await listFiles()) {
    for (const text of (await readFile(file, "utf8")).split("\n").filter(Boolean)) {
      let at = "";
      try {
        at = (JSON.parse(text) as AuditEntry).at ?? "";
      } catch {
        // kept as it is
      }
      out.push({ text, at, file });
    }
  }
  return out;
}

/** The entries after the cursor (entries are in time order; equal times are counted). */
function afterCursor(lines: Line[], cursor: AuditCursor): Line[] {
  if (!cursor) return lines.filter((line) => line.at);
  let sameSeen = 0;
  return lines.filter((line) => {
    if (!line.at || line.at < cursor.at) return false;
    if (line.at > cursor.at) return true;
    sameSeen += 1;
    return sameSeen > cursor.n;
  });
}

function nextCursor(cursor: AuditCursor, sent: Line[], all: Line[]): AuditCursor {
  const last = sent.at(-1)?.at;
  if (!last) return cursor;
  return {
    at: last,
    n:
      all.filter((line) => line.at === last && sent.includes(line)).length +
      (cursor?.at === last ? cursor.n : 0),
  };
}

const compact = (iso: string) => iso.replace(/[-:.]/g, "");

/** The storage key of a chunk: by the day of its first entry, named by its first and last times. */
export function chunkKey(first: string, last: string): string {
  const day = first.slice(0, 10).split("-").join("/");
  return `${AUDIT}${day}/${compact(first)}_${compact(last)}_${randomBytes(3).toString("hex")}.jsonl`;
}

/** The time of a chunk's last entry, from its name (for retention). */
export function chunkLast(key: string): string | null {
  const match = key.match(/_(\d{8}T\d{9}Z)_[0-9a-f]+\.jsonl$/);
  if (!match) return null;
  const t = match[1];
  return `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}T${t.slice(9, 11)}:${t.slice(11, 13)}:${t.slice(13, 15)}.${t.slice(15, 18)}Z`;
}

async function sendAudit(
  backend: Backend,
  mode: "both" | "remote",
): Promise<{ sent: number; pending: number }> {
  const log = await import("../audit/log.server.ts");
  if (mode === "remote") await log.rotateForSending();
  let cursor = (await readStored()).auditCursor ?? null;
  const all = await localAudit();
  const fresh = afterCursor(all, cursor);
  let sent = 0;
  for (let i = 0; i < fresh.length; i += CHUNK_LINES) {
    const chunk = fresh.slice(i, i + CHUNK_LINES);
    await backend.put(
      chunkKey(chunk[0].at, chunk.at(-1)!.at),
      Buffer.from(`${chunk.map((line) => line.text).join("\n")}\n`),
    );
    cursor = nextCursor(cursor, chunk, all);
    const saved = cursor;
    await updateStored((stored) => ({ ...stored, auditCursor: saved }));
    sent += chunk.length;
  }
  if (mode === "remote") {
    // Every closed file's entries are on storage now (a failed send threw above): remove them here.
    // A file with a line that has no date is kept, so nothing that wasn't sent is ever lost.
    const files = [...new Set(all.map((line) => line.file))].filter(
      (file) => !log.isCurrentFile(file),
    );
    for (const file of files) {
      if (all.filter((line) => line.file === file).every((line) => line.at))
        await rm(file, { force: true });
    }
  }
  forgetListing();
  const pending = afterCursor(await localAudit(), cursor).length;
  return { sent, pending };
}

/** Leaving Remote: the chunks on storage come back as files here (named so they sort in time order). */
async function pullAudit(backend: Backend): Promise<number> {
  let pulled = 0;
  let newest: string | null = null;
  for (const key of (await backend.list(AUDIT)).filter((item) => item.endsWith(".jsonl")).sort()) {
    const data = await backend.get(key);
    if (!data) continue;
    const last = chunkLast(key) ?? new Date().toISOString();
    const id = key.match(/_([0-9a-f]+)\.jsonl$/)?.[1] ?? "x";
    // The same chunk always lands in the same file, so a pull that stopped halfway can simply run again.
    await writeFile(path.join(auditDir(), `audit-${last.replace(/[:.]/g, "-")}-${id}.log`), data, {
      mode: 0o600,
    });
    pulled += data.toString("utf8").split("\n").filter(Boolean).length;
    if (!newest || last > newest) newest = last;
  }
  return pulled;
}

// ---- One run ------------------------------------------------------------------------------------

async function send(): Promise<SendResult> {
  const stored = await readStored();
  const previous: SyncState = {
    lastAt: null,
    lastOk: null,
    lastError: null,
    sentBackups: 0,
    sentAudit: 0,
    pendingBackups: 0,
    pendingAudit: 0,
    ...stored.sync,
  };
  // Backups and the audit log may each use a different storage, or none.
  const needed = (what: DataKind) =>
    (stored[what] ?? "local") !== "local" || Boolean(stored.pull?.[what]);
  const wanted = (["backups", "audit"] as const).filter(
    (what) => needed(what) && placeFor(stored, what),
  );
  if (!wanted.length) return previous;
  const backends: Partial<Record<DataKind, Backend | null>> = {};
  for (const what of wanted) {
    const place = placeFor(stored, what)!;
    backends[what] = place.verified ? await storage(place.id) : null;
  }
  const failing = wanted.filter((what) => !backends[what]);
  if (failing.length === wanted.length) {
    // Set up, but failing its test: say so rather than showing the last run's numbers.
    const paused: SyncState = {
      ...previous,
      lastAt: new Date().toISOString(),
      lastOk: false,
      lastError:
        "The storage failed its last test, so nothing is sent until it passes (Settings → Data storage).",
      sentBackups: 0,
      sentAudit: 0,
    };
    noteSendRun(paused.lastAt!);
    if (previous.lastError !== paused.lastError || previous.lastOk !== false)
      await updateStored((current) => ({ ...current, sync: paused }));
    return paused;
  }
  const licensed = await storageLicensed();
  const result: SyncState = {
    ...previous,
    lastAt: new Date().toISOString(),
    lastOk: true,
    lastError: null,
    sentBackups: 0,
    sentAudit: 0,
  };
  const problems: string[] = [];
  const attempt = async (what: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      problems.push(`${what}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const backups = backends.backups !== undefined ? (stored.backups ?? "local") : "local";
  const audit = backends.audit !== undefined ? (stored.audit ?? "local") : "local";
  for (const what of failing)
    problems.push(
      `${what === "backups" ? "Backups" : "Audit log"}: its storage failed its last test, so nothing is sent there until it passes`,
    );
  const backupsBackend = backends.backups ?? null;
  const auditBackend = backends.audit ?? null;
  // Sending needs the license; bringing data back never does.
  if (backups !== "local" && licensed && backupsBackend) {
    await attempt("Backups", async () => {
      const done = await sendBackups(
        backupsBackend,
        backups,
        placeFor(stored, "backups")!.id,
        previous.lastOk === false ? 1 : previous.pendingBackups,
      );
      result.sentBackups = done.sent;
      result.pendingBackups = done.pending;
    });
  } else {
    sentMode = null; // not sending now: the next send walks everything again
    result.pendingBackups =
      backups === "remote"
        ? (await localBackupKeys()).filter((key) => key.endsWith(".txt")).length
        : 0;
  }
  if (audit !== "local" && licensed && auditBackend) {
    await attempt("Audit log", async () => {
      const done = await sendAudit(auditBackend, audit);
      result.sentAudit = done.sent;
      result.pendingAudit = done.pending;
    });
  } else {
    result.pendingAudit = 0;
  }
  if (stored.pull?.backups && backups !== "remote" && backupsBackend) {
    await attempt("Bringing backups back", async () => {
      await pullBackups(backupsBackend);
      await updateStored((current) => ({ ...current, pull: { ...current.pull, backups: false } }));
    });
  }
  if (stored.pull?.audit && audit !== "remote" && auditBackend) {
    await attempt("Bringing the audit log back", async () => {
      await pullAudit(auditBackend);
      // Storage has all of it: with "both", only newer entries go up from now on.
      const lines = await localAudit();
      const last = lines.filter((line) => line.at).at(-1)?.at;
      const cursor: AuditCursor = last
        ? { at: last, n: lines.filter((line) => line.at === last).length }
        : null;
      await updateStored((current) => ({
        ...current,
        pull: { ...current.pull, audit: false },
        auditCursor: cursor,
      }));
    });
  }
  if (problems.length) {
    result.lastOk = false;
    result.lastError = problems.join(" · ");
    // Said once when it starts failing (or the reason changes), not on every try every 2 minutes;
    // Settings → Data storage shows the current state.
    if (result.lastError !== lastLogged)
      console.error(
        `[storage] ${result.lastError} (trying again every 2 minutes; see Settings → Data storage)`,
      );
    lastLogged = result.lastError;
  } else if (lastLogged) {
    console.log("[storage] Sending to storage works again.");
    lastLogged = null;
  }
  // Written only when something changed; the time of the run is kept in memory (E-3).
  noteSendRun(result.lastAt!);
  const same = (a: SyncState, b: SyncState) =>
    JSON.stringify({ ...a, lastAt: null }) === JSON.stringify({ ...b, lastAt: null });
  if (!same(result, previous) || !stored.sync?.lastAt)
    await updateStored((current) => ({ ...current, sync: result }));
  return result;
}

let timer: ReturnType<typeof setInterval> | null = null;
/** The last problem written to the console, so the same one isn't repeated. */
let lastLogged: string | null = null;

/** Starts sending: every 2 minutes, and a few seconds after new backups. */
export function ensureSender() {
  const shared = globalThis as { __portbeeStorageSender?: boolean };
  if (timer || shared.__portbeeStorageSender) return;
  shared.__portbeeStorageSender = true;
  onSendSoon(() => void sendNow().catch(() => undefined));
  timer = setInterval(() => void sendNow().catch(() => undefined), 120_000);
  timer.unref?.();
  setTimeout(() => void sendNow().catch(() => undefined), 20_000).unref?.();
}
