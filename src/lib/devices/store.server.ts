import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { switchLimitMessage } from "../edition.ts";
import type { Limits } from "../license/types.ts";
import { cleanSwitchLines, parseSwitchLine } from "../switches/parse.ts";
import { VENDORS, type VendorId } from "../vendors/catalog.ts";
import { BUILTIN_TYPES, slugOf, typeForVendor } from "./kinds.ts";
import { normalize } from "./tree.ts";
import type { Device, Inventory, NamedKind } from "./types.ts";

/**
 * The one device inventory, in data/devices.json. Older versions kept it in three places
 * (switches.json with its groups, and Config Backups' backup-devices.json); those are read once,
 * merged into devices.json, and left in place untouched as a backup.
 */
const dataDir = () => path.join(process.cwd(), "data");
const file = () => path.join(dataDir(), "devices.json");

const vendorIds = new Set<string>(VENDORS.map((vendor) => vendor.id));

/** Added types or vendors: each with a usable id, once. */
function cleanKinds(value: unknown, taken: Set<string>): NamedKind[] {
  const out: NamedKind[] = [];
  for (const item of Array.isArray(value) ? (value as Partial<NamedKind>[]) : []) {
    if (!item || typeof item.id !== "string" || typeof item.name !== "string") continue;
    if (item.id !== slugOf(item.id) || !item.id || taken.has(item.id)) continue;
    taken.add(item.id);
    out.push({ id: item.id, name: item.name.slice(0, 40) });
  }
  return out;
}

function clean(parsed: unknown): Inventory {
  const value = (parsed && typeof parsed === "object" ? parsed : {}) as Partial<Inventory>;
  const taken = new Set([...BUILTIN_TYPES.map((type) => type.id), ...vendorIds]);
  const types = cleanKinds(value.types, taken);
  const vendors = cleanKinds(value.vendors, taken);
  const typeIds = new Set([...BUILTIN_TYPES, ...types].map((type) => type.id));
  const addedVendors = new Set(vendors.map((vendor) => vendor.id));
  const groups = (Array.isArray(value.groups) ? value.groups : [])
    .filter((group) => group && typeof group.id === "string" && typeof group.name === "string")
    .map((group) => ({
      id: group.id,
      name: group.name,
      parentId: typeof group.parentId === "string" ? group.parentId : null,
    }));
  const seen = new Set<string>();
  const devices: Device[] = [];
  for (const device of Array.isArray(value.devices) ? value.devices : []) {
    if (!device || typeof device.ip !== "string" || seen.has(device.ip)) continue;
    seen.add(device.ip);
    const customVendor =
      typeof device.customVendor === "string" && addedVendors.has(device.customVendor)
        ? device.customVendor
        : null;
    const vendor: VendorId = customVendor
      ? "other"
      : vendorIds.has(device.vendor)
        ? device.vendor
        : "cisco";
    devices.push({
      name: typeof device.name === "string" ? device.name : "",
      ip: device.ip,
      vendor,
      // Lists from before types: the usual type for the vendor. A deleted type: Other.
      type:
        typeof device.type === "string"
          ? typeIds.has(device.type)
            ? device.type
            : "other"
          : typeForVendor(vendor),
      customVendor,
      groupId: typeof device.groupId === "string" ? device.groupId : null,
    });
  }
  return normalize({ groups, devices, types, vendors });
}

// The one-time move, per data folder (a server has one; tests use several).
const migrating = new Map<string, Promise<void>>();

export async function loadInventory(): Promise<Inventory> {
  const dir = dataDir();
  if (!migrating.has(dir)) {
    migrating.set(
      dir,
      migrate().catch((err: unknown) => {
        migrating.delete(dir);
        throw err;
      }),
    );
  }
  await migrating.get(dir);
  try {
    return clean(JSON.parse(await readFile(file(), "utf8")));
  } catch {
    return { groups: [], devices: [] };
  }
}

async function write(inventory: Inventory) {
  await mkdir(dataDir(), { recursive: true });
  // Write to a temporary file first, so a crash mid-write never leaves a half-written list.
  const temp = `${file()}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(normalize(inventory), null, 2), "utf8");
  await rename(temp, file());
}

// One change at a time, so two quick saves never overwrite each other.
let queue: Promise<unknown> = Promise.resolve();

/**
 * Changes the inventory. The list may not grow past the license limit; a list that is already
 * longer (from an ended license) can still be changed, just not grown.
 */
export function changeInventory(
  limits: Limits,
  change: (current: Inventory) => Inventory,
): Promise<Inventory> {
  const run = queue.then(async () => {
    const current = await loadInventory();
    const next = normalize(change(current));
    if (
      limits.switches !== null &&
      next.devices.length > limits.switches &&
      next.devices.length > current.devices.length
    ) {
      throw new Error(switchLimitMessage(limits));
    }
    await write(next);
    return next;
  });
  queue = run.catch(() => undefined);
  return run;
}

export const newGroupId = () => randomUUID();

// ---- One-time move from the older files ------------------------------------------------------

async function readJson(name: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed = JSON.parse(await readFile(path.join(dataDir(), name), "utf8")) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const lines = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

async function migrate(): Promise<void> {
  try {
    await readFile(file());
    return; // Already moved.
  } catch {
    // Not yet.
  }
  const switches = await readJson("switches.json");
  // Before switches.json, MAC Lookup and Port security each had their own list.
  const lookup = switches ? null : await readJson("macfind.json");
  const portsec = switches ? null : await readJson("portsec.json");
  const backups = await readJson("backup-devices.json");
  if (!switches && !lookup && !portsec && !backups) return;
  // Very old versions saved a switch login in macfind.json. Logins are never stored: wipe it.
  if (lookup && ("username" in lookup || "password" in lookup)) {
    await writeFile(
      path.join(dataDir(), "macfind.json"),
      JSON.stringify({ switches: lines(lookup.switches) }, null, 2),
      "utf8",
    );
  }

  const shared = cleanSwitchLines(
    switches ? lines(switches.switches) : [...lines(lookup?.switches), ...lines(portsec?.switches)],
  );
  const flatGroups = (
    switches?.groups && typeof switches.groups === "object" ? switches.groups : {}
  ) as Record<string, unknown>;
  const vendors = (
    backups?.vendors && typeof backups.vendors === "object" ? backups.vendors : {}
  ) as Record<string, unknown>;
  const extra = Array.isArray(backups?.extra)
    ? (backups.extra as { name?: unknown; ip?: unknown; vendor?: unknown; group?: unknown }[])
    : [];

  const groupIds = new Map<string, string>();
  const groupOf = (name: unknown): string | null => {
    if (typeof name !== "string" || !name.trim()) return null;
    const key = name.trim();
    if (!groupIds.has(key)) groupIds.set(key, randomUUID());
    return groupIds.get(key)!;
  };
  const devices: Device[] = [];
  const seen = new Set<string>();
  for (const line of shared) {
    const row = parseSwitchLine(line);
    if (!row || seen.has(row.ip)) continue;
    seen.add(row.ip);
    const picked = vendors[row.ip];
    const vendor: VendorId =
      typeof picked === "string" && vendorIds.has(picked) ? (picked as VendorId) : row.vendor;
    devices.push({
      name: row.name,
      ip: row.ip,
      vendor,
      type: typeForVendor(vendor),
      customVendor: null,
      groupId: groupOf(flatGroups[row.ip]),
    });
  }
  for (const item of extra) {
    if (typeof item?.ip !== "string" || seen.has(item.ip)) continue;
    seen.add(item.ip);
    const vendor: VendorId =
      typeof item.vendor === "string" && vendorIds.has(item.vendor)
        ? (item.vendor as VendorId)
        : "cisco";
    devices.push({
      name: typeof item.name === "string" ? item.name : "",
      ip: item.ip,
      vendor,
      type: typeForVendor(vendor),
      customVendor: null,
      groupId: groupOf(item.group),
    });
  }
  const groups = [...groupIds].map(([name, id]) => ({ id, name, parentId: null }));
  await write({ groups, devices });
  console.log(
    `[devices] Moved ${devices.length} devices and ${groups.length} groups into data/devices.json.`,
  );
}
