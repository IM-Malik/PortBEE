/** Prefix (6, 7 or 9 hex digits) to company name. Built from the IEEE registry. */
export type VendorTable = Record<string, string>;

export const PRIVATE_ADDRESS = "Private address";

/** 12 uppercase hex digits, or null when the text is not a MAC address. */
export function macHex(mac: string): string | null {
  const hex = mac.replace(/[^0-9a-fA-F]/g, "");
  return hex.length === 12 && /^[0-9a-fA-F:.\-\s]+$/.test(mac.trim()) ? hex.toUpperCase() : null;
}

/** Phones and laptops often use a random "locally administered" address. It has no manufacturer. */
export function isPrivateMac(hex: string): boolean {
  return (parseInt(hex.slice(0, 2), 16) & 0x02) !== 0;
}

/**
 * The company a MAC address belongs to.
 * Returns "Private address" for randomized addresses and null when it is unknown or not a MAC.
 */
export function lookupVendor(mac: string, table: VendorTable): string | null {
  const hex = macHex(mac);
  if (!hex) return null;
  if (isPrivateMac(hex)) return PRIVATE_ADDRESS;
  // The longest registered prefix is the most specific, so try it first.
  return table[hex.slice(0, 9)] ?? table[hex.slice(0, 7)] ?? table[hex.slice(0, 6)] ?? null;
}
