import { groupAndBelow } from "./tree.ts";
import type { Inventory } from "./types.ts";

/**
 * Device logins: the usernames and passwords PortBee uses to sign in to switches, firewalls,
 * servers and the rest. They are kept on the Devices page, in one place, and every tool uses them
 * (MAC Lookup, Port Inspector, Config Backups, Buttons, IPAM, Subnet Scan).
 *
 * A login is put on groups (every device inside, sub-groups too) and/or on single devices, and can
 * leave out devices inside its groups. Which login a device uses:
 *   1. Your own (personal) logins come before the shared ones.
 *   2. A login ticked on the device itself comes before one from a group.
 *   3. Among groups, the closest one to the device wins (a sub-group before its parent).
 *   4. A login that leaves the device out is skipped, so the next one applies.
 *
 * This file is shared by the server (which signs in) and the pages (which show who uses what).
 * Passwords never come here: they stay encrypted on the server.
 */

export type LoginScope = "shared" | "personal";

/** What a login covers. */
export type LoginTargets = {
  /** Groups: every device inside, sub-groups included. */
  groups: string[];
  /** Single devices (by IP), wherever they are. */
  devices: string[];
  /** Devices inside its groups that it leaves out. */
  excluded: string[];
};

/** A login as the pages see it: never with its password. */
export type LoginView = LoginTargets & {
  id: string;
  name: string;
  username: string;
  scope: LoginScope;
  /** Who changed it last, and when. */
  updatedBy: string | null;
  updatedAt: string | null;
};

/** For each device IP, the login it uses (for whoever asked), or none. */
export type LoginCoverage = Record<
  string,
  { id: string; name: string; username: string; scope: LoginScope } | null
>;

/** The groups a device is in, closest first: its own group, then its parent, and so on. */
function groupsOf(inventory: Inventory, groupId: string | null): string[] {
  const byId = new Map(inventory.groups.map((group) => [group.id, group]));
  const out: string[] = [];
  for (let id = groupId; id && byId.has(id) && !out.includes(id); id = byId.get(id)!.parentId)
    out.push(id);
  return out;
}

/** The login a device uses, from one list (personal or shared), or null. */
function pick<T extends LoginTargets>(logins: T[], ip: string, chain: string[]): T | null {
  const direct = logins.find((login) => login.devices.includes(ip));
  if (direct) return direct;
  for (const group of chain) {
    const found = logins.find(
      (login) => login.groups.includes(group) && !login.excluded.includes(ip),
    );
    if (found) return found;
  }
  return null;
}

/** The login a device uses: personal ones first, then shared. For one device; see loginLookup for many. */
export function loginForDevice<T extends LoginTargets>(
  inventory: Inventory,
  ip: string,
  personal: T[],
  shared: T[],
): T | null {
  const device = inventory.devices.find((item) => item.ip === ip);
  const chain = groupsOf(inventory, device?.groupId ?? null);
  return pick(personal, ip, chain) ?? pick(shared, ip, chain);
}

/**
 * The same rules as loginForDevice, for many devices at once (the Devices page, a backup run): the
 * group tree and each login's lists are turned into lookups once, so a list of thousands of
 * devices takes thousands of steps, not millions (audit E-6).
 */
export function loginLookup<T extends LoginTargets>(
  inventory: Inventory,
  personal: T[],
  shared: T[],
): (ip: string) => T | null {
  const parentOf = new Map(inventory.groups.map((group) => [group.id, group.parentId]));
  const groupOf = new Map(inventory.devices.map((device) => [device.ip, device.groupId]));
  const prepare = (logins: T[]) =>
    logins.map((login) => ({
      login,
      devices: new Set(login.devices),
      groups: new Set(login.groups),
      excluded: new Set(login.excluded),
    }));
  const lists = [prepare(personal), prepare(shared)];
  // The chain of groups above each group, worked out once per group.
  const chains = new Map<string, string[]>();
  const chainOf = (groupId: string | null): string[] => {
    if (!groupId) return [];
    const known = chains.get(groupId);
    if (known) return known;
    const out: string[] = [];
    for (
      let id: string | null | undefined = groupId;
      id && parentOf.has(id) && !out.includes(id);
      id = parentOf.get(id)
    )
      out.push(id);
    chains.set(groupId, out);
    return out;
  };
  return (ip) => {
    const chain = chainOf(groupOf.get(ip) ?? null);
    for (const list of lists) {
      const direct = list.find((item) => item.devices.has(ip));
      if (direct) return direct.login;
      for (const group of chain) {
        const found = list.find((item) => item.groups.has(group) && !item.excluded.has(ip));
        if (found) return found.login;
      }
    }
    return null;
  };
}

/** Which devices a login reaches by its own ticks (ignoring other logins): for its "used on" count. */
export function devicesReached(inventory: Inventory, targets: LoginTargets): string[] {
  const inGroups = new Set<string>();
  for (const group of targets.groups)
    for (const id of groupAndBelow(inventory, group)) inGroups.add(id);
  const devices = new Set(targets.devices);
  const excluded = new Set(targets.excluded);
  return inventory.devices
    .filter(
      (device) =>
        devices.has(device.ip) ||
        (device.groupId !== null && inGroups.has(device.groupId) && !excluded.has(device.ip)),
    )
    .map((device) => device.ip);
}

/** Whether a device is ticked in the tree, from a login's targets (checked for that device alone). */
export function isTicked(inventory: Inventory, targets: LoginTargets, ip: string): boolean {
  if (targets.devices.includes(ip)) return true;
  if (targets.excluded.includes(ip)) return false;
  const device = inventory.devices.find((item) => item.ip === ip);
  return groupsOf(inventory, device?.groupId ?? null).some((group) =>
    targets.groups.includes(group),
  );
}

/**
 * Ticks or unticks one device in the tree. Inside a ticked group, unticking leaves it out
 * (excluded); ticking it again takes it back. Outside, it is added or removed on its own.
 */
export function toggleDevice(
  inventory: Inventory,
  targets: LoginTargets,
  ip: string,
): LoginTargets {
  const device = inventory.devices.find((item) => item.ip === ip);
  const coveredByGroup = groupsOf(inventory, device?.groupId ?? null).some((group) =>
    targets.groups.includes(group),
  );
  const ticked = isTicked(inventory, targets, ip);
  if (coveredByGroup) {
    return ticked
      ? {
          ...targets,
          devices: targets.devices.filter((item) => item !== ip),
          excluded: [...targets.excluded, ip],
        }
      : { ...targets, excluded: targets.excluded.filter((item) => item !== ip) };
  }
  return ticked
    ? { ...targets, devices: targets.devices.filter((item) => item !== ip) }
    : { ...targets, devices: [...targets.devices, ip] };
}

/** A group's tick box: all of it ticked, none, or some ("mixed"). */
export function groupTick(
  inventory: Inventory,
  targets: LoginTargets,
  groupId: string,
): "all" | "none" | "some" {
  const below = groupAndBelow(inventory, groupId);
  const inside = inventory.devices
    .filter((device) => device.groupId && below.has(device.groupId))
    .map((device) => device.ip);
  if (!inside.length)
    return groupsOf(inventory, groupId).some((group) => targets.groups.includes(group))
      ? "all"
      : "none";
  const reached = new Set(devicesReached(inventory, targets));
  const ticked = inside.filter((ip) => reached.has(ip)).length;
  return ticked === inside.length ? "all" : ticked === 0 ? "none" : "some";
}

/**
 * Ticks or unticks a whole group. Ticking covers every device inside, and any added there later;
 * what was left out inside it is taken back. Unticking leaves the whole group out, even when a
 * group around it stays ticked.
 */
export function toggleGroup(
  inventory: Inventory,
  targets: LoginTargets,
  groupId: string,
): LoginTargets {
  const below = groupAndBelow(inventory, groupId);
  const inside = new Set(
    inventory.devices
      .filter((device) => device.groupId && below.has(device.groupId))
      .map((device) => device.ip),
  );
  const parentTicked = groupsOf(inventory, groupId)
    .slice(1)
    .some((group) => targets.groups.includes(group));
  const rest = {
    groups: targets.groups.filter((group) => !below.has(group)),
    devices: targets.devices.filter((ip) => !inside.has(ip)),
    excluded: targets.excluded.filter((ip) => !inside.has(ip)),
  };
  if (groupTick(inventory, targets, groupId) === "all") {
    // Untick. Under a ticked parent the devices inside are left out instead.
    return parentTicked ? { ...rest, excluded: [...rest.excluded, ...inside] } : rest;
  }
  // Tick. Under a ticked parent, taking the left-out devices back is enough.
  return parentTicked ? rest : { ...rest, groups: [...rest.groups, groupId] };
}

/** Drops ticks on groups and devices that no longer exist. */
export function tidyTargets(inventory: Inventory, targets: LoginTargets): LoginTargets {
  const groups = new Set(inventory.groups.map((group) => group.id));
  const ips = new Set(inventory.devices.map((device) => device.ip));
  return {
    groups: targets.groups.filter((group) => groups.has(group)),
    devices: targets.devices.filter((ip) => ips.has(ip)),
    excluded: targets.excluded.filter((ip) => ips.has(ip)),
  };
}
