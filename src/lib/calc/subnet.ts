import { intToIp, ipToInt, maskToPrefix } from "../subnet/parse.ts";

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;

export type SubnetInfo = {
  ip: string;
  prefix: number;
  mask: string;
  wildcard: string;
  network: string;
  broadcast: string;
  firstUsable: string;
  lastUsable: string;
  total: number;
  usable: number;
  kind: string;
  start: number;
  end: number;
};

export type SubnetPiece = {
  cidr: string;
  network: string;
  first: string;
  last: string;
  broadcast: string;
  usable: number;
};

function maskBits(prefix: number): number {
  return prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
}

/**
 * Accepts "10.1.2.3/24", "10.1.2.3 255.255.255.0", "10.1.2.3 0.0.0.255" (wildcard)
 * and "10.1.2.3/255.255.255.0".
 */
export function parseSubnetInput(
  input: string,
): { ip: string; prefix: number } | { error: string } {
  const raw = input.trim();
  if (!raw) return { error: "Enter an address with a prefix, such as 10.1.2.3/24." };

  let address: string;
  let tail: string;
  const slash = raw.indexOf("/");
  if (slash !== -1) {
    address = raw.slice(0, slash).trim();
    tail = raw.slice(slash + 1).trim();
  } else {
    const parts = raw.split(/\s+/);
    address = parts[0];
    tail = parts.slice(1).join(" ");
  }

  if (!IPV4.test(address)) return { error: "Enter a valid IPv4 address." };
  if (!tail) return { error: "Add a prefix (/24) or a mask (255.255.255.0)." };

  let prefix = maskToPrefix(tail);
  if (prefix === null && IPV4.test(tail)) {
    // Not a valid mask: it may be a wildcard such as 0.0.0.255.
    prefix = maskToPrefix(intToIp((~ipToInt(tail) >>> 0) as number));
  }
  if (prefix === null) return { error: "That prefix or mask is not valid." };
  return { ip: address, prefix };
}

export function addressKind(ip: string): string {
  const n = ipToInt(ip);
  const inside = (base: string, prefix: number) => (n & maskBits(prefix)) >>> 0 === ipToInt(base);
  if (inside("0.0.0.0", 8)) return "This network (0.0.0.0/8)";
  if (inside("10.0.0.0", 8)) return "Private (RFC 1918)";
  if (inside("172.16.0.0", 12)) return "Private (RFC 1918)";
  if (inside("192.168.0.0", 16)) return "Private (RFC 1918)";
  if (inside("100.64.0.0", 10)) return "Shared address space (CGNAT)";
  if (inside("127.0.0.0", 8)) return "Loopback";
  if (inside("169.254.0.0", 16)) return "Link-local";
  if (inside("224.0.0.0", 4)) return "Multicast";
  if (inside("240.0.0.0", 4)) return "Reserved";
  return "Public";
}

export function calcSubnet(input: string): SubnetInfo | { error: string } {
  const parsed = parseSubnetInput(input);
  if ("error" in parsed) return parsed;
  const { ip, prefix } = parsed;
  const bits = maskBits(prefix);
  const start = (ipToInt(ip) & bits) >>> 0;
  const end = (start | (~bits >>> 0)) >>> 0;
  const total = 2 ** (32 - prefix);
  const usable = prefix >= 31 ? total : total - 2;
  return {
    ip,
    prefix,
    mask: intToIp(bits),
    wildcard: intToIp(~bits >>> 0),
    network: intToIp(start),
    broadcast: intToIp(end),
    firstUsable: intToIp(prefix >= 31 ? start : start + 1),
    lastUsable: intToIp(prefix >= 31 ? end : end - 1),
    total,
    usable,
    kind: addressKind(ip),
    start,
    end,
  };
}

/** Cut a subnet into equal smaller ones. Returns the first `limit` pieces and how many there are in all. */
export function splitSubnet(
  info: Pick<SubnetInfo, "start" | "prefix">,
  newPrefix: number,
  limit = 256,
): { pieces: SubnetPiece[]; total: number } {
  if (!Number.isInteger(newPrefix) || newPrefix <= info.prefix || newPrefix > 32)
    return { pieces: [], total: 0 };
  const size = 2 ** (32 - newPrefix);
  const total = 2 ** (newPrefix - info.prefix);
  const pieces: SubnetPiece[] = [];
  for (let k = 0; k < total && k < limit; k++) {
    const start = info.start + k * size;
    const end = start + size - 1;
    pieces.push({
      cidr: `${intToIp(start)}/${newPrefix}`,
      network: intToIp(start),
      first: intToIp(newPrefix >= 31 ? start : start + 1),
      last: intToIp(newPrefix >= 31 ? end : end - 1),
      broadcast: intToIp(end),
      usable: newPrefix >= 31 ? size : size - 2,
    });
  }
  return { pieces, total };
}

export function ipInSubnet(
  info: Pick<SubnetInfo, "start" | "end">,
  ip: string,
): boolean | { error: string } {
  const value = ip.trim();
  if (!IPV4.test(value)) return { error: "Enter a valid IPv4 address." };
  const n = ipToInt(value);
  return n >= info.start && n <= info.end;
}
