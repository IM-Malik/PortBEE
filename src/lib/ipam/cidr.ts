import { intToIp, ipToInt, maskToPrefix } from "../subnet/parse.ts";

export type Cidr = {
  cidr: string;
  network: string;
  prefix: number;
  start: number;
  end: number;
  usable: number;
  size: number;
};

const MAX_SCAN = 4096;

export function parseCidr(input: string): Cidr | { error: string } {
  const raw = input.trim();
  const slash = raw.lastIndexOf("/");
  if (slash <= 0) return { error: "Enter a network in CIDR form, like 10.33.39.0/23." };
  const prefix = maskToPrefix(raw.slice(slash + 1));
  const address = raw.slice(0, slash).trim();
  if (prefix === null || prefix < 8 || prefix > 32)
    return { error: "Prefix must be from /8 to /32." };
  if (!/^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/.test(address)) {
    return { error: "Enter an IPv4 network." };
  }
  const bits = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const start = (ipToInt(address) & bits) >>> 0;
  const end = (start | (~bits >>> 0)) >>> 0;
  const usable = prefix >= 31 ? end - start + 1 : Math.max(0, end - start - 1);
  return {
    cidr: `${intToIp(start)}/${prefix}`,
    network: intToIp(start),
    prefix,
    start,
    end,
    usable,
    size: end - start + 1,
  };
}

export function canScan(cidr: Cidr): boolean {
  return cidr.usable > 0 && cidr.usable <= MAX_SCAN;
}

export function usableIps(cidr: Cidr): string[] {
  if (!canScan(cidr)) return [];
  const first = cidr.prefix >= 31 ? cidr.start : cidr.start + 1;
  const last = cidr.prefix >= 31 ? cidr.end : cidr.end - 1;
  const ips: string[] = [];
  for (let n = first; n <= last; n++) ips.push(intToIp(n));
  return ips;
}

export function contains(parent: Cidr, child: Cidr): boolean {
  return child.prefix > parent.prefix && child.start >= parent.start && child.end <= parent.end;
}
