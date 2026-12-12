export type ParsedSubnet = {
  network: string;
  prefix: number;
  mask: string;
  first: number;
  last: number;
  hosts: string[];
};

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;

export const MAX_SUBNET_HOSTS = 1024;

export function ipToInt(ip: string): number {
  const parts = ip.split(".").map(Number);
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

export function intToIp(value: number): string {
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
}

export function prefixToMask(prefix: number): string {
  if (prefix <= 0) return "0.0.0.0";
  if (prefix >= 32) return "255.255.255.255";
  const bits = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return intToIp(bits);
}

export function maskToPrefix(mask: string): number | null {
  const trimmed = mask.trim();
  if (!trimmed) return null;
  const cidr = trimmed.startsWith("/") ? trimmed.slice(1) : trimmed;
  if (/^\d{1,2}$/.test(cidr)) {
    const prefix = Number(cidr);
    if (prefix >= 0 && prefix <= 32) return prefix;
    return null;
  }
  if (!IPV4.test(trimmed)) return null;
  const n = ipToInt(trimmed);
  let bits = 0;
  let seenZero = false;
  for (let i = 31; i >= 0; i--) {
    const bit = (n >>> i) & 1;
    if (bit === 1) {
      if (seenZero) return null;
      bits += 1;
    } else {
      seenZero = true;
    }
  }
  return bits;
}

export function parseSubnet(address: string, mask: string): ParsedSubnet | { error: string } {
  let raw = address.trim();
  let prefix: number | null = null;

  const slash = raw.indexOf("/");
  if (slash !== -1) {
    prefix = maskToPrefix(raw.slice(slash + 1));
    raw = raw.slice(0, slash).trim();
  }

  if (!IPV4.test(raw)) return { error: "Enter an IPv4 network address." };

  if (prefix === null) {
    prefix = maskToPrefix(mask);
  }
  if (prefix === null) return { error: "Enter a mask like 255.255.255.0 or 24." };
  if (prefix < 22) {
    return {
      error: "Subnet Scan handles up to 1,024 addresses. Use a /22 or a longer prefix (/23, /24…).",
    };
  }
  if (prefix > 32)
    return { error: "That prefix isn't valid. Use a number from 0 to 32, like /24." };

  const ipNum = ipToInt(raw);
  const maskBits = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const network = (ipNum & maskBits) >>> 0;
  const broadcast = (network | (~maskBits >>> 0)) >>> 0;

  const first = prefix >= 31 ? network : network + 1;
  const last = prefix >= 31 ? broadcast : broadcast - 1;
  if (last < first) return { error: "That range has no host addresses." };

  const count = last - first + 1;
  if (count > MAX_SUBNET_HOSTS) {
    return { error: `Range has ${count} hosts. Max is ${MAX_SUBNET_HOSTS} (/22 or smaller).` };
  }

  const hosts: string[] = [];
  for (let n = first; n <= last; n++) hosts.push(intToIp(n));

  return {
    network: intToIp(network),
    prefix,
    mask: prefixToMask(prefix),
    first,
    last,
    hosts,
  };
}
