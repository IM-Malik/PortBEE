import { isLocked } from "../edition";
import type { InventoryView } from "./types";

/** Opens the Devices page, where the list is edited. */
export function openDevicesPage() {
  window.dispatchEvent(new CustomEvent("portbee:open-devices"));
}

/** IPs of the devices past the license limit, in the order shown (the server counts the same way). */
export function lockedIpsOf(view: InventoryView): Set<string> {
  return new Set(
    view.devices.filter((_, index) => isLocked(index, view.limit)).map((device) => device.ip),
  );
}
