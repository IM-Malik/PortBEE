import { vendorFromWord } from "../vendors/catalog.ts";
import { allTypes, typeForVendor, vendorChoiceOf } from "./kinds.ts";
import type { Device, DeviceGroup, Inventory } from "./types.ts";

/**
 * The inventory as a tree, and its text form. Used by the server (saving, limits) and the pages
 * (the tree, the pickers), so both always agree on the order.
 */

export type TreeNode = {
  group: DeviceGroup;
  /** How deep: 0 for a top-level group. */
  depth: number;
  /** Its own devices, then its subgroups. */
  devices: Device[];
  children: TreeNode[];
};

export type Tree = { devices: Device[]; groups: TreeNode[] };

/** Groups whose parent is missing (or that would loop) are treated as top-level. */
function parentOf(group: DeviceGroup, byId: Map<string, DeviceGroup>): string | null {
  const seen = new Set([group.id]);
  let parent = group.parentId;
  while (parent) {
    if (seen.has(parent) || !byId.has(parent)) return null;
    seen.add(parent);
    parent = byId.get(parent)!.parentId;
  }
  return group.parentId;
}

export function buildTree(inventory: Inventory): Tree {
  const byId = new Map(inventory.groups.map((group) => [group.id, group]));
  const kids = new Map<string | null, DeviceGroup[]>();
  for (const group of inventory.groups) {
    const parent = parentOf(group, byId);
    kids.set(parent, [...(kids.get(parent) ?? []), group]);
  }
  const devicesIn = new Map<string | null, Device[]>();
  for (const device of inventory.devices) {
    const groupId = device.groupId && byId.has(device.groupId) ? device.groupId : null;
    devicesIn.set(groupId, [...(devicesIn.get(groupId) ?? []), device]);
  }
  const node = (group: DeviceGroup, depth: number): TreeNode => ({
    group,
    depth,
    devices: devicesIn.get(group.id) ?? [],
    children: (kids.get(group.id) ?? []).map((child) => node(child, depth + 1)),
  });
  return {
    devices: devicesIn.get(null) ?? [],
    groups: (kids.get(null) ?? []).map((group) => node(group, 0)),
  };
}

/** Every device in a group and all groups inside it. */
export function devicesUnder(node: TreeNode): Device[] {
  return [...node.devices, ...node.children.flatMap(devicesUnder)];
}

/** The devices in the order shown: those in no group, then each group depth first. */
export function displayOrder(inventory: Inventory): Device[] {
  const tree = buildTree(inventory);
  return [...tree.devices, ...tree.groups.flatMap(devicesUnder)];
}

/** The groups in the order shown, depth first, with their depth. */
export function groupsInOrder(inventory: Inventory): { group: DeviceGroup; depth: number }[] {
  const walk = (nodes: TreeNode[]): { group: DeviceGroup; depth: number }[] =>
    nodes.flatMap((node) => [{ group: node.group, depth: node.depth }, ...walk(node.children)]);
  return walk(buildTree(inventory).groups);
}

/** "Building A / Floor 1" for a group, or "" for none. */
export function groupPath(inventory: Inventory, groupId: string | null): string {
  const byId = new Map(inventory.groups.map((group) => [group.id, group]));
  const names: string[] = [];
  const seen = new Set<string>();
  for (let id = groupId; id && byId.has(id) && !seen.has(id); id = byId.get(id)!.parentId) {
    seen.add(id);
    names.unshift(byId.get(id)!.name);
  }
  return names.join(" / ");
}

/** The ids of a group and every group inside it. */
export function groupAndBelow(inventory: Inventory, groupId: string): Set<string> {
  const out = new Set([groupId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const group of inventory.groups) {
      if (group.parentId && out.has(group.parentId) && !out.has(group.id)) {
        out.add(group.id);
        grew = true;
      }
    }
  }
  return out;
}

/** Puts the devices and groups in the order shown, so the saved order matches the screen. */
export function normalize(inventory: Inventory): Inventory {
  const order = groupsInOrder(inventory).map((item) => item.group);
  const ids = new Set(order.map((group) => group.id));
  const groups = order.map((group) =>
    group.parentId && !ids.has(group.parentId) ? { ...group, parentId: null } : group,
  );
  const devices = displayOrder({ groups, devices: inventory.devices }).map((device) =>
    device.groupId && !ids.has(device.groupId) ? { ...device, groupId: null } : device,
  );
  return { ...inventory, groups, devices };
}

// ---- Text form ---------------------------------------------------------------------------------

/** One device as a line of the text form: "name IP type vendor" (no vendor word when it has none). */
export function formatDeviceLine(device: Device): string {
  return [device.name, device.ip, device.type, vendorChoiceOf(device)].filter(Boolean).join(" ");
}

/**
 * The inventory as text: one device per line ("name IP type", then the vendor if it has one), and
 * a header line before each group. "##" starts a top-level group, "###" a group inside it, "####"
 * one level deeper, and so on. "##" alone goes back to no group.
 */
export function toText(inventory: Inventory): string {
  const tree = buildTree(inventory);
  const lines = tree.devices.map(formatDeviceLine);
  const walk = (node: TreeNode) => {
    lines.push(`${"#".repeat(node.depth + 2)} ${node.group.name}`);
    lines.push(...node.devices.map(formatDeviceLine));
    node.children.forEach(walk);
  };
  tree.groups.forEach(walk);
  return lines.join("\n");
}

const isIp = (word: string) => /^[\d.]+$/.test(word) || word.includes(":");

/**
 * Reads one device line: "name IP type vendor", "IP type", and so on. The type and vendor words
 * come after the address, in either order. A line with no type takes the usual one for its vendor
 * (a Cisco is a switch); with no type and no vendor it is a problem. Returns the problem as text.
 */
export function parseDeviceLine(
  line: string,
  inventory: Pick<Inventory, "types" | "vendors">,
): Omit<Device, "groupId"> | string {
  const words = line.trim().split(/\s+/);
  const typeIds = new Set(allTypes(inventory).map((type) => type.id));
  const vendorIds = new Set((inventory.vendors ?? []).map((vendor) => vendor.id));
  let type: string | null = null;
  let vendor: Pick<Device, "vendor" | "customVendor"> | null = null;
  // The type and vendor words, from the end.
  while (words.length > 1) {
    const word = words[words.length - 1].toLowerCase();
    if (!type && typeIds.has(word)) type = word;
    else if (!vendor && vendorIds.has(word)) vendor = { vendor: "other", customVendor: word };
    else if (!vendor && vendorFromWord(word))
      vendor = { vendor: vendorFromWord(word)!, customVendor: null };
    else break;
    words.pop();
  }
  // A word after an IP address that is no type or vendor (a typo, or one not added yet).
  const ipAt = words.findIndex(isIp);
  if (ipAt >= 0 && ipAt < words.length - 1) {
    const unknown = words.slice(ipAt + 1).join(" ");
    return `"${unknown}" is not a type or vendor PortBee knows (add it under Types and vendors first).`;
  }
  const ip = words.pop() ?? "";
  if (!isDeviceAddress(ip))
    return `"${ip}" is not an IP address or hostname (write "name IP type", or start a comment with #).`;
  if (!type && vendor && vendor.vendor !== "other") type = typeForVendor(vendor.vendor);
  if (!type)
    return `Add the device's type after the address (${[...typeIds].slice(0, 6).join(", ")}…).`;
  return {
    name: words.join(" "),
    ip,
    type,
    ...(vendor ?? { vendor: "other", customVendor: null }),
  };
}

/** A header line: its depth (0 = top level) and name, or null for a device line. "##" alone gives name "". */
export function headerOf(line: string): { depth: number; name: string } | null {
  const match = /^\s*(#{2,})(?:\s+(.*))?$/.exec(line);
  if (!match) return null;
  return {
    depth: match[1].length - 2,
    name: (match[2] ?? "").trim().replace(/\s+/g, " ").slice(0, 60),
  };
}

/** IPv4 (each part 0–255), IPv6, or a hostname such as "core-1" or "sw1.example.net". */
export function isDeviceAddress(value: string): boolean {
  if (value.length > 64) return false;
  if (/^[\d.]+$/.test(value)) {
    const parts = value.split(".");
    return (
      parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
    );
  }
  if (value.includes(":"))
    return /^[0-9a-f:.]+$/i.test(value) && value.split("::").length <= 2 && /[0-9a-f]/i.test(value);
  const label = "[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?";
  return new RegExp(`^${label}(?:\\.${label})*$`, "i").test(value);
}

/**
 * Reads the text form. Lines starting with a single "#" are comments and are left out. Groups keep
 * their ids when their path ("Site / Building") is unchanged, so renaming nothing changes nothing. A
 * header deeper than one level below the last one is placed one level below it. A device listed
 * twice keeps its first place (noted, not an error).
 */
export function fromText(
  text: string,
  previous: Inventory,
  newId: () => string,
): { inventory: Inventory; problems: string[]; notes: string[] } {
  const oldByPath = new Map(
    previous.groups.map((group) => [groupPath(previous, group.id), group.id]),
  );
  const groups: DeviceGroup[] = [];
  const byPath = new Map<string, DeviceGroup>();
  const devices: Device[] = [];
  const firstLine = new Map<string, number>();
  const problems: string[] = [];
  const notes: string[] = [];
  let stack: DeviceGroup[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    const number = index + 1;
    if (!line || /^#(?!#)/.test(line)) return;
    const header = headerOf(line);
    if (header) {
      if (!header.name) {
        stack = [];
        return;
      }
      const depth = Math.min(header.depth, stack.length);
      const parents = stack.slice(0, depth);
      const path = [...parents.map((group) => group.name), header.name].join(" / ");
      let group = byPath.get(path);
      if (!group) {
        group = {
          id: oldByPath.get(path) ?? newId(),
          name: header.name,
          parentId: parents.at(-1)?.id ?? null,
        };
        byPath.set(path, group);
        groups.push(group);
      }
      stack = [...parents, group];
      return;
    }
    const row = parseDeviceLine(line, previous);
    if (typeof row === "string") {
      problems.push(`Line ${number}: ${row}`);
      return;
    }
    if (row.name.length > 80) {
      problems.push(`Line ${number}: the name is longer than 80 characters.`);
      return;
    }
    const earlier = firstLine.get(row.ip.toLowerCase());
    if (earlier) {
      notes.push(`Line ${number}: ${row.ip} is already on line ${earlier}; this line is left out.`);
      return;
    }
    firstLine.set(row.ip.toLowerCase(), number);
    devices.push({
      ...row,
      name: row.name.replace(/\s+/g, "-"),
      groupId: stack.at(-1)?.id ?? null,
    });
  });
  return { inventory: normalize({ ...previous, groups, devices }), problems, notes };
}

export type InventoryDiff = {
  added: Device[];
  removed: Device[];
  /** Same IP, but a new name, type, vendor or group. */
  changed: { before: Device; after: Device; what: string[] }[];
  groupsAdded: string[];
  groupsRemoved: string[];
};

/** What saving `next` over `previous` would change, for the preview and the audit log. */
export function diffInventory(previous: Inventory, next: Inventory): InventoryDiff {
  const old = new Map(previous.devices.map((device) => [device.ip, device]));
  const now = new Map(next.devices.map((device) => [device.ip, device]));
  const changed: InventoryDiff["changed"] = [];
  for (const after of next.devices) {
    const before = old.get(after.ip);
    if (!before) continue;
    const what: string[] = [];
    if (before.name !== after.name) what.push("name");
    if (before.type !== after.type) what.push("type");
    if (vendorChoiceOf(before) !== vendorChoiceOf(after)) what.push("vendor");
    if (groupPath(previous, before.groupId) !== groupPath(next, after.groupId)) what.push("group");
    if (what.length) changed.push({ before, after, what });
  }
  const oldPaths = new Set(previous.groups.map((group) => groupPath(previous, group.id)));
  const newPaths = new Set(next.groups.map((group) => groupPath(next, group.id)));
  return {
    added: next.devices.filter((device) => !old.has(device.ip)),
    removed: previous.devices.filter((device) => !now.has(device.ip)),
    changed,
    groupsAdded: [...newPaths].filter((path) => !oldPaths.has(path)),
    groupsRemoved: [...oldPaths].filter((path) => !newPaths.has(path)),
  };
}
