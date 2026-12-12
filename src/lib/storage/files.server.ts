import type { Backend } from "./backend.server.ts";
import { modeOf, placeFor, readStored, savedBackend, type DataKind } from "./settings.server.ts";

/**
 * Reading what is kept on storage, for the pages: one connection per storage, a short-lived
 * listing, and a cache of files (backup copies and audit chunks never change once written).
 * Config Backups and the audit log can be kept on different storages; each read goes to the
 * storage that kind uses, told apart by where the file lives:
 *
 * On storage, backups are under backups/ in the same layout as data/backups on this server
 * (config/<run>/<device>.txt and config/<run>/.meta/<device>.json), and the audit log is under
 * audit/<year>/<month>/<day>/<first>_<last>_<id>.jsonl.
 */
export const BACKUPS = "backups/";
export const AUDIT = "audit/";

const shared = new Map<string, { backend: Backend; timer: ReturnType<typeof setTimeout> | null }>();
let generation = 0;

/** A storage's connection, opened on first use and closed after a minute unused. null when it isn't there or failed its test. */
export async function storage(placeId: string | null): Promise<Backend | null> {
  if (!placeId) return null;
  const open = shared.get(placeId);
  if (open) {
    if (open.timer) clearTimeout(open.timer);
    open.timer = setTimeout(() => close(placeId), 60_000);
    open.timer.unref?.();
    return open.backend;
  }
  const mine = generation;
  const backend = await savedBackend(placeId);
  if (!backend || mine !== generation) {
    backend?.close();
    return null;
  }
  shared.set(placeId, { backend, timer: null });
  return storage(placeId);
}

/** The connection to the storage a kind uses (Config Backups, or the audit log). */
export async function storageFor(what: DataKind): Promise<Backend | null> {
  return storage(placeFor(await readStored(), what)?.id ?? null);
}

/** Backups and audit chunks live in different folders, so a key says which storage it is on. */
const kindOf = (key: string): DataKind => (key.startsWith(AUDIT) ? "audit" : "backups");

function close(placeId: string) {
  const open = shared.get(placeId);
  if (open?.timer) clearTimeout(open.timer);
  open?.backend.close();
  shared.delete(placeId);
}

/** Forget every connection and everything cached (the settings changed). */
export function resetStorage() {
  generation += 1;
  for (const id of [...shared.keys()]) close(id);
  listing = null;
  auditListing = null;
  files.clear();
}

// ---- Listing ----------------------------------------------------------------------------------

let listing: { at: number; keys: string[] } | null = null;
/** The last error reading storage, shown on the pages; null after a read works again. */
export let readError: string | null = null;

/** Every backup file on storage, relative to backups/. null when storage could not be read. */
export async function remoteBackupKeys(): Promise<string[] | null> {
  if (listing && Date.now() - listing.at < 60_000) return listing.keys;
  const backend = await storageFor("backups");
  if (!backend) return null;
  try {
    const keys = (await backend.list(BACKUPS)).map((key) => key.slice(BACKUPS.length));
    listing = { at: Date.now(), keys };
    readError = null;
    return keys;
  } catch (err) {
    readError = err instanceof Error ? err.message : String(err);
    return null;
  }
}

export function forgetListing() {
  listing = null;
  auditListing = null;
}

let auditListing: { at: number; keys: string[] } | null = null;

/** Every audit chunk on storage (keys from the storage root), oldest first. null when it can't be read. */
export async function remoteAuditKeys(): Promise<string[] | null> {
  if (auditListing && Date.now() - auditListing.at < 60_000) return auditListing.keys;
  const backend = await storageFor("audit");
  if (!backend) return null;
  try {
    const keys = (await backend.list(AUDIT)).filter((key) => key.endsWith(".jsonl")).sort();
    auditListing = { at: Date.now(), keys };
    readError = null;
    return keys;
  } catch (err) {
    readError = err instanceof Error ? err.message : String(err);
    return null;
  }
}

// ---- Files ------------------------------------------------------------------------------------

const files = new Map<string, Buffer>();
const MAX_CACHED = 400;

/** A file on storage (key from the storage root), or null. Cached. */
export async function remoteRead(key: string): Promise<Buffer | null> {
  const hit = files.get(key);
  if (hit) {
    files.delete(key);
    files.set(key, hit);
    return hit;
  }
  const backend = await storageFor(kindOf(key));
  if (!backend) return null;
  try {
    const data = await backend.get(key);
    readError = null;
    if (data && data.length < 2_000_000) {
      files.set(key, data);
      if (files.size > MAX_CACHED) files.delete(files.keys().next().value!);
    }
    return data;
  } catch (err) {
    readError = err instanceof Error ? err.message : String(err);
    return null;
  }
}

export async function remoteDelete(key: string): Promise<void> {
  files.delete(key);
  const backend = await storageFor(kindOf(key));
  if (!backend) return;
  await backend.remove(key);
  listing = null;
  auditListing = null;
}

/** Whether backups are browsed from storage now (Remote). */
export async function backupsOnStorage(): Promise<boolean> {
  return (await modeOf("backups")) === "remote";
}

// ---- Asking the sender to run soon --------------------------------------------------------------

let hook: (() => void) | null = null;
let soon: ReturnType<typeof setTimeout> | null = null;

/** Set by the sender when it starts. */
export function onSendSoon(fn: () => void) {
  hook = fn;
}

/** New data is waiting: send it in a few seconds (several calls in a row count once). */
export function sendSoon() {
  if (!hook || soon) return;
  soon = setTimeout(() => {
    soon = null;
    hook?.();
  }, 3_000);
  soon.unref?.();
}
