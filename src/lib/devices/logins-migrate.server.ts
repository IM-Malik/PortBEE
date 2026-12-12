import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { open, seal } from "../crypto/secret-box.server.ts";
import { vendorProfile, type VendorId } from "../vendors/catalog.ts";
import { loadInventory } from "./store.server.ts";

/**
 * Before the Devices page had logins, they were saved in two other places. The first time device
 * logins are read, those are moved in, so nothing has to be typed again:
 *
 * - Config Backups' saved account → a shared login "Backup account" on every device (all top-level
 *   groups and the devices in no group). Each per-vendor account → a shared login on that vendor's
 *   devices, which comes first for them.
 * - Buttons' per-person logins → personal logins for that PortBee user, one per username and
 *   password, on the devices of the buttons they were saved for.
 *
 * The old files are left as they were (nothing is deleted); they are just no longer used.
 */

type Out = {
  id: string;
  name: string;
  username: string;
  pass: string;
  groups: string[];
  devices: string[];
  excluded: string[];
  updatedBy: string | null;
  updatedAt: string | null;
};

async function json(name: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path.join(process.cwd(), "data", name), "utf8"));
  } catch {
    return null;
  }
}

export async function olderLogins(): Promise<{ shared: Out[]; personal: Record<string, Out[]> }> {
  const inventory = await loadInventory();
  const now = new Date().toISOString();
  const shared: Out[] = [];
  const personal: Record<string, Out[]> = {};
  const make = (
    name: string,
    username: string,
    pass: string,
    targets: Partial<Pick<Out, "groups" | "devices" | "excluded">>,
  ): Out => ({
    id: randomUUID(),
    name,
    username,
    pass,
    groups: targets.groups ?? [],
    devices: targets.devices ?? [],
    excluded: targets.excluded ?? [],
    updatedBy: null,
    updatedAt: now,
  });

  // Config Backups: per-vendor accounts first (a device ticked directly comes before its group).
  const backups = (await json("backup-settings.json")) as {
    account?: { user?: string; pass?: string } | null;
    vendorAccounts?: Record<string, { user?: string; pass?: string } | undefined>;
  } | null;
  const ownVendors = new Set<string>();
  for (const [vendor, account] of Object.entries(backups?.vendorAccounts ?? {})) {
    if (!account?.user || !account.pass) continue;
    ownVendors.add(vendor);
    const devices = inventory.devices
      .filter((device) => device.vendor === vendor)
      .map((device) => device.ip);
    shared.push(
      make(
        `${vendorProfile(vendor as VendorId).short} backup account`,
        account.user,
        account.pass,
        { devices },
      ),
    );
  }
  if (backups?.account?.user && backups.account.pass) {
    shared.push(
      make("Backup account", backups.account.user, backups.account.pass, {
        groups: inventory.groups
          .filter((group) => group.parentId === null)
          .map((group) => group.id),
        devices: inventory.devices
          .filter((device) => device.groupId === null && !ownVendors.has(device.vendor))
          .map((device) => device.ip),
      }),
    );
  }

  // Buttons: each person's logins, one per username and password.
  const buttonLogins = (await json("button-logins.json")) as Record<
    string,
    Record<string, { username?: string; password?: string }>
  > | null;
  const buttons =
    (
      (await json("buttons.json")) as {
        buttons?: { id: string; devices?: { ip: string }[] }[];
      } | null
    )?.buttons ?? [];
  const known = new Set(inventory.devices.map((device) => device.ip));
  for (const [user, perButton] of Object.entries(buttonLogins ?? {})) {
    const byCredential = new Map<string, Out>();
    for (const [buttonId, saved] of Object.entries(perButton ?? {})) {
      if (!saved?.username || !saved.password) continue;
      let plain: string;
      try {
        plain = open(saved.password);
      } catch {
        continue;
      }
      const key = `${saved.username}\u0000${plain}`;
      const devices = (buttons.find((button) => button.id === buttonId)?.devices ?? [])
        .map((device) => device.ip)
        .filter((ip) => known.has(ip));
      const existing = byCredential.get(key);
      if (existing) existing.devices = [...new Set([...existing.devices, ...devices])];
      else byCredential.set(key, make(saved.username, saved.username, seal(plain), { devices }));
    }
    const list = [...byCredential.values()];
    // Two logins with the same username (different passwords) get told apart.
    list.forEach((login, index) => {
      if (list.findIndex((other) => other.name === login.name) !== index)
        login.name = `${login.name} (${index + 1})`;
    });
    if (list.length) personal[user] = list;
  }
  return { shared, personal };
}
