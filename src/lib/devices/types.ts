import type { VendorId } from "../vendors/catalog.ts";

/**
 * The device inventory: every device PortBee knows (switches, firewalls, controllers), in
 * groups that can sit inside other groups, as deep as you like. It is edited in one place, the
 * Devices page; every tool picks from it. Kept in data/devices.json.
 */

export type DeviceGroup = {
  id: string;
  name: string;
  /** The group it sits in; null at the top. */
  parentId: string | null;
};

export type Device = {
  /** Host name, no spaces. May be empty: the IP is shown instead. */
  name: string;
  /** IP address or hostname. Unique: it identifies the device everywhere. */
  ip: string;
  /**
   * How PortBee talks to it (backup commands, which tools work). "other" when it has no vendor
   * or one people added (see customVendor).
   */
  vendor: VendorId;
  /** The type's id: one of the built-in types (see kinds.ts) or one people added. */
  type: string;
  /** The id of a vendor people added, or null. Its `vendor` is then "other". */
  customVendor: string | null;
  /** The group it is in; null when in none. */
  groupId: string | null;
};

/** A device type or vendor people added on the Devices page. The id is its name as one word. */
export type NamedKind = { id: string; name: string };

/**
 * The saved inventory. Devices are kept in the order they are shown: devices in no group first,
 * then each group's own devices and subgroups, depth first. The license limit counts in that order.
 */
export type Inventory = {
  groups: DeviceGroup[];
  devices: Device[];
  /** Types people added (the built-in ones are not saved). */
  types?: NamedKind[];
  /** Vendors people added. */
  vendors?: NamedKind[];
};

export type InventoryView = Inventory & {
  /** Most devices the license allows. null: unlimited. */
  limit: number | null;
  limitName: string;
};
