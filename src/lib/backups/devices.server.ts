import { lockedMessage, withinLimit } from "../edition.ts";
import { loadInventory } from "../devices/store.server.ts";
import { groupPath } from "../devices/tree.ts";
import { currentLimits } from "../license/store.server.ts";
import { formatSwitchLine, parseSwitchLine } from "../switches/parse.ts";
import { vendorProfile } from "../vendors/catalog.ts";
import type { BackupDevice } from "./types.ts";

/** Every device of the inventory (see ../devices), in the order shown, for Config Backups. */
export async function listBackupDevices(): Promise<BackupDevice[]> {
  const inventory = await loadInventory();
  return inventory.devices.map((device) => ({
    name: device.name,
    ip: device.ip,
    vendor: device.vendor,
    group: groupPath(inventory, device.groupId),
  }));
}

/** The devices that work with the current license: the first ones in the list (see withinLimit). */
export async function activeBackupDevices(): Promise<BackupDevice[]> {
  return withinLimit(await listBackupDevices(), (await currentLimits()).switches);
}

/** The devices as "name IP vendor" lines, the form the backup run reads. Devices over the limit are left out. */
export async function backupLines(): Promise<string[]> {
  return (await activeBackupDevices()).map((row) => formatSwitchLine(row));
}

/** Keeps only requested devices that are in the list, so a backup never reaches a device nobody added. */
export async function onlyBackupDevices(requested: string[]): Promise<string[]> {
  const devices = await listBackupDevices();
  const active = new Set((await activeBackupDevices()).map((row) => row.ip));
  const limits = await currentLimits();
  const byIp = new Map(devices.map((row) => [row.ip, row]));
  return requested.map((value) => {
    const ip = parseSwitchLine(value)?.ip ?? value;
    const row = byIp.get(ip);
    if (!row) throw new Error(`${value} is not in the device list.`);
    if (!active.has(row.ip)) throw new Error(lockedMessage(describeDevice(row), limits));
    return formatSwitchLine(row);
  });
}

export function describeDevice(row: {
  name: string;
  ip: string;
  vendor: import("../vendors/catalog.ts").VendorId;
}): string {
  return `${row.name || row.ip} (${row.ip}, ${vendorProfile(row.vendor).short})`;
}
