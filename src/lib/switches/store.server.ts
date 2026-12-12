import { lockedMessage, withinLimit } from "../edition.ts";
import { typeForVendor } from "../devices/kinds.ts";
import { changeInventory, loadInventory } from "../devices/store.server.ts";
import { currentLimits } from "../license/store.server.ts";
import { cleanSwitchLines, formatSwitchLine, parseSwitchLine } from "./parse.ts";

/**
 * The Cisco switches of the device inventory (see ../devices), as "name IP" lines, for Switch
 * lookup, Port security, Favourite Ports and IPAM's ARP lookup. The inventory itself is edited on
 * the Devices page.
 */
export async function loadSwitches(): Promise<string[]> {
  return (await loadInventory()).devices
    .filter((device) => device.vendor === "cisco")
    .map(formatSwitchLine);
}

/**
 * The switches that work with the current license: the inventory's first devices up to the limit,
 * in the order shown (see withinLimit). The rest stay in the list, read-only.
 */
export async function activeSwitches(): Promise<string[]> {
  const { devices } = await loadInventory();
  const active = new Set(
    withinLimit(devices, (await currentLimits()).switches).map((device) => device.ip),
  );
  return devices
    .filter((device) => device.vendor === "cisco" && active.has(device.ip))
    .map(formatSwitchLine);
}

/** Keeps only the requested switches that are in the inventory, so a check never reaches a switch nobody added. */
export async function onlySavedSwitches(requested: string[]): Promise<string[]> {
  const saved = await loadSwitches();
  const active = new Set(await activeSwitches());
  const byIp = new Map(saved.map((line) => [parseSwitchLine(line)?.ip ?? "", line]));
  const out: string[] = [];
  for (const line of requested) {
    const ip = parseSwitchLine(line)?.ip;
    const match = ip ? byIp.get(ip) : undefined;
    if (!match)
      throw new Error(`${line} is not in the device list. Add it on the Devices page first.`);
    if (!active.has(match)) throw new Error(lockedMessage(match, await currentLimits()));
    out.push(match);
  }
  return out;
}

/**
 * Replaces the inventory's Cisco switches with these lines, keeping other devices and each kept
 * switch's group. For scripts and tests; people edit the inventory on the Devices page.
 */
export async function saveSwitches(
  values: string[],
): Promise<{ switches: string[]; limit: number | null }> {
  const next = cleanSwitchLines(values);
  const limits = await currentLimits();
  const saved = await changeInventory(limits, (current) => {
    const known = new Map(current.devices.map((device) => [device.ip, device]));
    const rows = next.map((line) => parseSwitchLine(line)!);
    const ips = new Set(rows.map((row) => row.ip));
    return {
      ...current,
      devices: [
        ...rows.map((row) => ({
          name: row.name,
          ip: row.ip,
          vendor: row.vendor,
          type: known.get(row.ip)?.type ?? typeForVendor(row.vendor),
          customVendor: null,
          groupId: known.get(row.ip)?.groupId ?? null,
        })),
        ...current.devices.filter((device) => device.vendor !== "cisco" && !ips.has(device.ip)),
      ],
    };
  });
  return {
    switches: saved.devices.filter((device) => device.vendor === "cisco").map(formatSwitchLine),
    limit: limits.switches,
  };
}
