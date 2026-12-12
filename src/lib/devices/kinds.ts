import { VENDORS, vendorFromWord, vendorProfile, type VendorId } from "../vendors/catalog.ts";
import type { Device, Inventory, NamedKind } from "./types.ts";

/**
 * Device types and vendors as people see them. Every device has a type (Switch, Router…, or one
 * added on the Devices page). The vendor is optional: one PortBee knows (Cisco, FortiGate, Aruba
 * WLC), one added on the Devices page, or none. Shared with the browser.
 *
 * A device's `vendor` field stays the profile that decides how PortBee talks to it (backups, which
 * tools work). A vendor added by people, or no vendor, uses the "other" profile: any SSH device,
 * Config Backups only.
 */

export const BUILTIN_TYPES: NamedKind[] = [
  { id: "switch", name: "Switch" },
  { id: "router", name: "Router" },
  { id: "firewall", name: "Firewall" },
  { id: "wireless-controller", name: "Wireless controller" },
  { id: "server", name: "Server" },
  { id: "other", name: "Other" },
];

/** The vendors PortBee knows, for choosing (the "other" profile is "no vendor"). */
export const BUILTIN_VENDORS = VENDORS.filter((vendor) => vendor.id !== "other");

/** The type a device gets when it has none yet (older lists): from its vendor. */
export function typeForVendor(vendor: VendorId): string {
  switch (vendorProfile(vendor).kind) {
    case "switch":
      return "switch";
    case "firewall":
      return "firewall";
    case "wireless controller":
      return "wireless-controller";
    default:
      return "other";
  }
}

/** "Load balancer" → "load-balancer": the word used for it in the text form. */
export function slugOf(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

export function allTypes(inventory: Pick<Inventory, "types">): NamedKind[] {
  return [...BUILTIN_TYPES, ...(inventory.types ?? [])];
}

export function typeName(inventory: Pick<Inventory, "types">, id: string): string {
  return allTypes(inventory).find((type) => type.id === id)?.name ?? "Other";
}

/** The vendor shown for a device: its added vendor, the one PortBee knows, or "" for none. */
export function vendorName(
  inventory: Pick<Inventory, "vendors">,
  device: Pick<Device, "vendor" | "customVendor">,
): string {
  if (device.customVendor)
    return inventory.vendors?.find((item) => item.id === device.customVendor)?.name ?? "";
  return device.vendor === "other" ? "" : vendorProfile(device.vendor).short;
}

/**
 * The vendor drop-down's value for a device: a built-in vendor id, an added vendor's id, or ""
 * for none. The ids never clash (see nameProblem), so one string says which.
 */
export function vendorChoiceOf(device: Pick<Device, "vendor" | "customVendor">): string {
  if (device.customVendor) return device.customVendor;
  return device.vendor === "other" ? "" : device.vendor;
}

/** Turns a vendor choice back into the device's fields; null when the choice is unknown. */
export function resolveVendorChoice(
  inventory: Pick<Inventory, "vendors">,
  choice: string,
): Pick<Device, "vendor" | "customVendor"> | null {
  if (!choice || choice === "other") return { vendor: "other", customVendor: null };
  const builtin = BUILTIN_VENDORS.find((vendor) => vendor.id === choice);
  if (builtin) return { vendor: builtin.id, customVendor: null };
  if (inventory.vendors?.some((item) => item.id === choice))
    return { vendor: "other", customVendor: choice };
  return null;
}

/**
 * Why a new type or vendor name can't be used, or null. Its word (see slugOf) must be new among
 * every type and vendor, built in or added, so a word in the text form always means one thing.
 * `except` is the id of the one being renamed.
 */
export function nameProblem(
  inventory: Pick<Inventory, "types" | "vendors">,
  kind: "type" | "vendor",
  name: string,
  except?: string,
): string | null {
  const word = slugOf(name);
  if (!name.trim()) return `Give the ${kind} a name.`;
  if (!word) return `Use letters or numbers in the ${kind}'s name.`;
  const builtinVendor = vendorFromWord(word);
  const clash: { kind: "type" | "vendor"; name: string } | undefined =
    [
      ...allTypes(inventory).map((type) => ({ kind: "type" as const, ...type })),
      ...(inventory.vendors ?? []).map((vendor) => ({ kind: "vendor" as const, ...vendor })),
    ].find((item) => item.id === word && item.id !== except) ??
    (builtinVendor ? { kind: "vendor", name: vendorProfile(builtinVendor).short } : undefined);
  if (!clash) return null;
  return clash.name.toLowerCase() === name.trim().toLowerCase()
    ? `There is already a ${clash.kind} called ${clash.name}.`
    : `"${name.trim()}" is too close to the ${clash.kind} ${clash.name}: choose another name.`;
}
