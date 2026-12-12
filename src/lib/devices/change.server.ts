import { currentLimits } from "../license/store.server.ts";
import type { InventoryChange } from "./functions.ts";
import {
  allTypes,
  nameProblem,
  resolveVendorChoice,
  slugOf,
  typeName,
  vendorName,
} from "./kinds.ts";
import { changeInventory, newGroupId } from "./store.server.ts";
import { diffInventory, fromText, groupAndBelow, groupPath, isDeviceAddress } from "./tree.ts";
import type { Device, Inventory } from "./types.ts";

/** Names have no spaces, so a device reads back from its "name IP" line. */
const cleanName = (name: string) => name.trim().replace(/\s+/g, "-");
const label = (device: Pick<Device, "name" | "ip">) => device.name || device.ip;

/** The type and vendor fields from the form's choices, checked against the lists. */
function kindsOf(
  inventory: Inventory,
  change: { type: string; vendor: string },
): Pick<Device, "type" | "vendor" | "customVendor"> {
  if (!allTypes(inventory).some((type) => type.id === change.type))
    throw new Error("That type was removed. Reload the page and choose another.");
  const vendor = resolveVendorChoice(inventory, change.vendor);
  if (!vendor) throw new Error("That vendor was removed. Reload the page and choose another.");
  return { type: change.type, ...vendor };
}

/** "Switch, Cisco" for the audit log. */
const kindsText = (inventory: Inventory, device: Device) =>
  [typeName(inventory, device.type), vendorName(inventory, device)].filter(Boolean).join(", ");

function requireGroup(inventory: Inventory, id: string | null): string | null {
  if (id && !inventory.groups.some((group) => group.id === id))
    throw new Error("That group was deleted. Reload the page.");
  return id;
}

function checkSiblingName(
  inventory: Inventory,
  name: string,
  parentId: string | null,
  except?: string,
) {
  const taken = inventory.groups.some(
    (group) =>
      group.parentId === parentId &&
      group.id !== except &&
      group.name.toLowerCase() === name.toLowerCase(),
  );
  if (taken) throw new Error(`There is already a group called "${name}" there.`);
}

/** Applies one change from the Devices page. Returns problems to show (text mode) and a line for the audit log. */

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export async function applyChange(
  change: InventoryChange,
): Promise<{ problems: string[]; summary: string }> {
  const limits = await currentLimits();
  let problems: string[] = [];
  let summary = "";
  await changeInventory(limits, (current) => {
    const pathOf = (id: string | null) => groupPath(current, id) || "no group";
    switch (change.action) {
      case "add-device": {
        const taken = current.devices.find((device) => device.ip === change.ip);
        if (taken)
          throw new Error(
            `${change.ip} is already in the list${taken.name ? ` as ${taken.name}` : ""}.`,
          );
        const device: Device = {
          name: cleanName(change.name),
          ip: change.ip,
          ...kindsOf(current, change),
          groupId: requireGroup(current, change.groupId),
        };
        summary = `added ${label(device)} (${device.ip}, ${kindsText(current, device)}) in ${pathOf(device.groupId)}`;
        return { ...current, devices: [...current.devices, device] };
      }
      case "edit-device": {
        const before = current.devices.find((device) => device.ip === change.ip);
        if (!before) throw new Error(`${change.ip} is not in the list any more. Reload the page.`);
        // A changed address must be a real one; an older, looser one can be kept as it is.
        if (change.newIp !== change.ip && !isDeviceAddress(change.newIp))
          throw new Error("Enter a real IP address (like 10.0.0.1) or hostname.");
        if (
          change.newIp !== change.ip &&
          current.devices.some((device) => device.ip === change.newIp)
        ) {
          throw new Error(`${change.newIp} is already in the list.`);
        }
        const after: Device = {
          name: cleanName(change.name),
          ip: change.newIp,
          ...kindsOf(current, change),
          groupId: requireGroup(current, change.groupId),
        };
        summary = `changed ${label(before)} (${before.ip}) to ${label(after)} (${after.ip}, ${kindsText(current, after)}) in ${pathOf(after.groupId)}`;
        return {
          ...current,
          devices: current.devices.map((device) => (device.ip === change.ip ? after : device)),
        };
      }
      case "delete-devices": {
        const gone = current.devices.filter((device) => change.ips.includes(device.ip));
        summary = `deleted ${gone.map((device) => `${label(device)} (${device.ip})`).join(", ")}`;
        return {
          ...current,
          devices: current.devices.filter((device) => !change.ips.includes(device.ip)),
        };
      }
      case "move-devices": {
        const target = requireGroup(current, change.groupId);
        const moved = current.devices.filter((device) => change.ips.includes(device.ip));
        summary = `moved ${moved.map(label).join(", ")} to ${pathOf(target)}`;
        // Moved devices go to the end of their new group.
        return {
          ...current,
          devices: [
            ...current.devices.filter((device) => !change.ips.includes(device.ip)),
            ...moved.map((device) => ({ ...device, groupId: target })),
          ],
        };
      }
      case "add-group": {
        const parentId = requireGroup(current, change.parentId);
        checkSiblingName(current, change.name, parentId);
        summary = `added group ${[groupPath(current, parentId), change.name].filter(Boolean).join(" / ")}`;
        return {
          ...current,
          groups: [...current.groups, { id: newGroupId(), name: change.name, parentId }],
        };
      }
      case "rename-group": {
        const group = current.groups.find((item) => item.id === change.id);
        if (!group) throw new Error("That group was deleted. Reload the page.");
        checkSiblingName(current, change.name, group.parentId, group.id);
        summary = `renamed group ${pathOf(group.id)} to ${change.name}`;
        return {
          ...current,
          groups: current.groups.map((item) =>
            item.id === group.id ? { ...item, name: change.name } : item,
          ),
        };
      }
      case "move-group": {
        const group = current.groups.find((item) => item.id === change.id);
        if (!group) throw new Error("That group was deleted. Reload the page.");
        const parentId = requireGroup(current, change.parentId);
        if (parentId && groupAndBelow(current, group.id).has(parentId))
          throw new Error("A group cannot go inside itself or one of its own subgroups.");
        checkSiblingName(current, group.name, parentId, group.id);
        summary = `moved group ${pathOf(group.id)} into ${pathOf(parentId)}`;
        // Moved groups go after their new siblings.
        return {
          ...current,
          groups: [
            ...current.groups.filter((item) => item.id !== group.id),
            { ...group, parentId },
          ],
        };
      }
      case "delete-group": {
        const group = current.groups.find((item) => item.id === change.id);
        if (!group) throw new Error("That group was deleted already.");
        // What was inside moves up one level; nothing is deleted with it.
        summary = `deleted group ${pathOf(group.id)}; its contents moved to ${pathOf(group.parentId)}`;
        return {
          ...current,
          groups: current.groups
            .filter((item) => item.id !== group.id)
            .map((item) =>
              item.parentId === group.id ? { ...item, parentId: group.parentId } : item,
            ),
          devices: current.devices.map((device) =>
            device.groupId === group.id ? { ...device, groupId: group.parentId } : device,
          ),
        };
      }
      case "save-text": {
        const read = fromText(change.text, current, newGroupId);
        problems = read.problems;
        if (problems.length) throw new Error(problems.slice(0, 5).join(" "));
        const diff = diffInventory(current, read.inventory);
        const names = (list: Device[]) =>
          list.length
            ? `: ${list.slice(0, 20).map(label).join(", ")}${list.length > 20 ? ", …" : ""}`
            : "";
        summary = [
          `edited as text: ${count(read.inventory.devices.length, "device")} in ${count(read.inventory.groups.length, "group")}`,
          `${diff.added.length} added${names(diff.added)}`,
          `${diff.changed.length} changed${names(diff.changed.map((item) => item.after))}`,
          `${diff.removed.length} removed${names(diff.removed)}`,
        ].join("; ");
        return read.inventory;
      }
      case "add-kind": {
        const problem = nameProblem(current, change.kind, change.name);
        if (problem) throw new Error(problem);
        const list = change.kind === "type" ? "types" : "vendors";
        summary = `added ${change.kind} ${change.name}`;
        return {
          ...current,
          [list]: [...(current[list] ?? []), { id: slugOf(change.name), name: change.name }],
        };
      }
      case "rename-kind": {
        const list = change.kind === "type" ? "types" : "vendors";
        const item = current[list]?.find((entry) => entry.id === change.id);
        if (!item) throw new Error(`That ${change.kind} was removed already. Reload the page.`);
        const problem = nameProblem(current, change.kind, change.name, item.id);
        if (problem) throw new Error(problem);
        // Its id is its name as one word, so it changes with the name (devices follow).
        const id = slugOf(change.name);
        const field = change.kind === "type" ? "type" : "customVendor";
        summary = `renamed ${change.kind} ${item.name} to ${change.name}`;
        return {
          ...current,
          [list]: current[list]!.map((entry) =>
            entry.id === item.id ? { id, name: change.name } : entry,
          ),
          devices: current.devices.map((device) =>
            device[field] === item.id ? { ...device, [field]: id } : device,
          ),
        };
      }
      case "delete-kind": {
        const list = change.kind === "type" ? "types" : "vendors";
        const item = current[list]?.find((entry) => entry.id === change.id);
        if (!item) throw new Error(`That ${change.kind} was removed already.`);
        const field = change.kind === "type" ? "type" : "customVendor";
        const using = current.devices.filter((device) => device[field] === item.id);
        if (using.length)
          throw new Error(
            `${count(using.length, "device")} ${using.length === 1 ? "is" : "are"} still set to ${item.name} (${using.slice(0, 5).map(label).join(", ")}${using.length > 5 ? ", …" : ""}). Change ${using.length === 1 ? "it" : "them"} first.`,
          );
        summary = `removed ${change.kind} ${item.name}`;
        return { ...current, [list]: current[list]!.filter((entry) => entry.id !== item.id) };
      }
    }
  });
  return { problems, summary };
}
