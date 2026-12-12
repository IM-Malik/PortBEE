import { createHash } from "node:crypto";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { readJsonFile, withFileLock, writeJsonFile } from "../files/json-file.server.ts";
import type { IpamNet } from "./types";

/**
 * Where IPAM keeps its networks: one small file per network, and an index of their order
 * (audit E-2). A scan or a note rewrites only its own network, not every network with every
 * address (tens of megabytes on a big IPAM).
 *
 *   data/ipam/index.json        { "nets": ["<id>", …] }  the networks, in order
 *   data/ipam/nets/<id>.json    one network with its addresses, notes and scan results
 *
 * IPAM from before this was one file, data/ipam.json: it is split up the first time IPAM is read,
 * and kept, untouched, in data/backups as ipam-before-split-<time>.json.
 *
 * Every change goes through updateNets: one at a time (a scan finishing while someone edits a note
 * can't undo either), and in an order that a crash in the middle can't break: new and changed
 * networks are written first, then the index; removed networks leave the index before their
 * files are deleted. A network file the index doesn't list is ignored (and tidied later).
 */
const dataDir = () => path.join(process.cwd(), "data");
const ipamDir = () => path.join(dataDir(), "ipam");
const indexPath = () => path.join(ipamDir(), "index.json");
const netsDir = () => path.join(ipamDir(), "nets");
const oldFile = () => path.join(dataDir(), "ipam.json");
const backupsDir = () => path.join(dataDir(), "backups");

/** A network's file name: its id when that is a plain name, otherwise a hash of it. */
function fileFor(id: string): string {
  const name = /^[A-Za-z0-9_-]{1,80}$/.test(id)
    ? id
    : `h-${createHash("sha256").update(id).digest("hex").slice(0, 32)}`;
  return path.join(netsDir(), `${name}.json`);
}

const exists = (file: string) =>
  stat(file).then(
    () => true,
    () => false,
  );

/** Splits a data/ipam.json from before into one file per network, once. Holds the IPAM lock. */
async function migrateIfNeeded(): Promise<void> {
  if (await exists(indexPath())) return;
  if (!(await exists(oldFile()))) return;
  // A file that can't be read throws (DataFileError) and is left as it is (C-1).
  const parsed = await readJsonFile<{ nets?: IpamNet[] }>(oldFile(), () => ({ nets: [] }));
  const nets = Array.isArray(parsed.nets) ? parsed.nets : [];
  await mkdir(netsDir(), { recursive: true });
  for (const net of nets) await writeJsonFile(fileFor(net.id), net, { mode: 0o644, pretty: false });
  await writeJsonFile(indexPath(), { nets: nets.map((net) => net.id) }, { mode: 0o644 });
  await mkdir(backupsDir(), { recursive: true });
  await rename(
    oldFile(),
    path.join(
      backupsDir(),
      `ipam-before-split-${new Date().toISOString().replace(/[:.]/g, "-")}.json`,
    ),
  );
}

async function readIndex(): Promise<string[]> {
  const parsed = await readJsonFile<{ nets?: unknown }>(indexPath(), () => ({ nets: [] }));
  return Array.isArray(parsed.nets)
    ? parsed.nets.filter((id): id is string => typeof id === "string")
    : [];
}

/** The networks as stored now. Assumes any migration is done. */
async function readNets(): Promise<IpamNet[]> {
  const nets: IpamNet[] = [];
  for (const id of await readIndex()) {
    // A network the index lists but whose file is gone (a crash between steps) is left out.
    const net = await readJsonFile<IpamNet | null>(fileFor(id), () => null);
    if (net && typeof net.id === "string") nets.push(net);
  }
  return nets;
}

/**
 * Every network, in order. Nothing stored yet: none. A file that can't be read throws
 * (DataFileError) instead of reading as empty, so it is never saved over (audit C-1).
 */
export async function loadNets(): Promise<IpamNet[]> {
  if (!(await exists(indexPath())) && (await exists(oldFile()))) {
    await withFileLock(indexPath(), migrateIfNeeded);
  }
  return readNets();
}

/**
 * Reads the networks, lets `change` make the new list, and saves what changed, with no other IPAM
 * change in between. `change` returns null to save nothing. Returns the networks as saved (or as
 * they are).
 */
export function updateNets(
  change: (nets: IpamNet[]) => IpamNet[] | null | Promise<IpamNet[] | null>,
): Promise<IpamNet[]> {
  return withFileLock(indexPath(), async () => {
    await migrateIfNeeded();
    const nets = await readNets();
    const next = await change(nets);
    if (!next) return nets;
    const before = new Map(nets.map((net) => [net.id, JSON.stringify(net)]));
    const keep = new Set(next.map((net) => net.id));
    await mkdir(netsDir(), { recursive: true });
    // 1. New and changed networks (only those: a scan rewrites its own network).
    for (const net of next) {
      if (before.get(net.id) !== JSON.stringify(net))
        await writeJsonFile(fileFor(net.id), net, { mode: 0o644, pretty: false });
    }
    // 2. The order, when it (or the set of networks) changed.
    const order = next.map((net) => net.id);
    if (order.join("\n") !== nets.map((net) => net.id).join("\n"))
      await writeJsonFile(indexPath(), { nets: order }, { mode: 0o644 });
    // 3. Files of networks no longer listed.
    for (const net of nets) if (!keep.has(net.id)) await rm(fileFor(net.id), { force: true });
    await tidy(keep);
    return next;
  });
}

/** Removes network files the index doesn't list (left by a crash between steps). */
async function tidy(keep: Set<string>): Promise<void> {
  const wanted = new Set([...keep].map((id) => path.basename(fileFor(id))));
  try {
    for (const name of await readdir(netsDir())) {
      if (name.endsWith(".json") && !wanted.has(name))
        await rm(path.join(netsDir(), name), { force: true });
    }
  } catch {
    // No folder yet.
  }
}

/** Keeps a dated copy of every network before something replaces them all. Keeps the newest 20. */
export async function backupCurrent(): Promise<string | null> {
  const nets = await readNets();
  if (!nets.length) return null;
  await mkdir(backupsDir(), { recursive: true });
  const target = path.join(
    backupsDir(),
    `ipam-${new Date().toISOString().replace(/[:.]/g, "-")}.json`,
  );
  await writeJsonFile(target, { nets }, { mode: 0o644, pretty: false });
  const files = (await readdir(backupsDir()))
    .filter((name) => /^ipam-\d.*\.json$/.test(name))
    .sort();
  for (const old of files.slice(0, Math.max(0, files.length - 20)))
    await rm(path.join(backupsDir(), old), { force: true });
  return target;
}

/** Replaces every network (one step, after any change in progress). Prefer updateNets for changes. */
export function saveNets(nets: IpamNet[]): Promise<IpamNet[]> {
  return updateNets(() => nets);
}
