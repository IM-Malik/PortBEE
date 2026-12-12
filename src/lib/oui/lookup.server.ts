import table from "./oui.json";
import { lookupVendor, macHex, type VendorTable } from "./vendor.ts";

/** Looks vendors up in the bundled IEEE table. No network access involved. */
export function vendorsFor(macs: string[]): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const mac of macs) {
    const hex = macHex(mac);
    if (hex) out[hex] = lookupVendor(hex, table as VendorTable);
  }
  return out;
}
