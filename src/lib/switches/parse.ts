import { DEFAULT_VENDOR, vendorFromWord, type VendorId } from "../vendors/catalog.ts";

export type DeviceLine = { name: string; ip: string; vendor: VendorId };

/**
 * Reads one line of the device list: "hostname IP vendor", "hostname IP" or just "IP".
 * The vendor word is optional and Cisco is the default, so lists from before vendors keep working.
 */
export function parseSwitchLine(line: string): DeviceLine | null {
  const parts = line.trim().split(/\s+/);
  if (parts.length === 0 || !parts[0]) return null;
  let vendor: VendorId = DEFAULT_VENDOR;
  if (parts.length >= 2) {
    const named = vendorFromWord(parts[parts.length - 1]);
    if (named) {
      vendor = named;
      parts.pop();
    }
  }
  if (parts.length === 1) return { name: "", ip: parts[0], vendor };
  const last = parts[parts.length - 1];
  const name = parts.slice(0, -1).join(" ");
  return { name, ip: last, vendor };
}

/** Writes a device back as one line. Cisco, the default, is left out. */
export function formatSwitchLine(row: DeviceLine): string {
  return [row.name, row.ip, row.vendor === DEFAULT_VENDOR ? "" : row.vendor]
    .filter(Boolean)
    .join(" ");
}

/** Tidies the list: one space between words, blank lines and group headers dropped, each IP only once (first one wins). */
export function cleanSwitchLines(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (/^\s*##/.test(value)) continue;
    const parsed = parseSwitchLine(value.trim().replace(/\s+/g, " "));
    if (!parsed || seen.has(parsed.ip)) continue;
    seen.add(parsed.ip);
    out.push(formatSwitchLine(parsed));
  }
  return out;
}
