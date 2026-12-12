import { parseCidr } from "./cidr.ts";
import type { IpamNet } from "./types.ts";

/** Addresses in a network that count as used: answering, or marked reserved. */
export function usedAddresses(net: IpamNet): Set<string> {
  const used = new Set<string>();
  for (const host of Array.isArray(net.hosts) ? net.hosts : []) {
    if (host.status === "up") used.add(host.ip);
  }
  for (const [ip, entry] of Object.entries(net.addresses ?? {})) {
    if (entry?.reserved) used.add(ip);
  }
  return used;
}

export function rollup(net: IpamNet, nets: IpamNet[]): { used: number; total: number } {
  const cidr = parseCidr(net.cidr);
  const total = "error" in cidr ? 0 : cidr.usable;
  const children = nets.filter((row) => row.parentId === net.id);
  if (children.length === 0) {
    return { used: Math.min(usedAddresses(net).size, total), total };
  }
  const assigned = children.reduce((sum, child) => {
    const childCidr = parseCidr(child.cidr);
    return sum + ("error" in childCidr ? 0 : childCidr.size);
  }, 0);
  return { used: Math.min(assigned, total), total };
}

export function usedPercent(counts: { used: number; total: number }): number {
  return counts.total > 0 ? Math.min(100, (counts.used / counts.total) * 100) : 0;
}

export function ipOrder(ip: string): number {
  return ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);
}

/** Every network at the bottom of the tree under `net`, the ones that can actually be scanned. */
export function leafDescendants(net: IpamNet, nets: IpamNet[]): IpamNet[] {
  const out: IpamNet[] = [];
  const walk = (parentId: string) => {
    for (const row of nets) {
      if (row.parentId !== parentId) continue;
      if (nets.some((other) => other.parentId === row.id)) walk(row.id);
      else out.push(row);
    }
  };
  walk(net.id);
  return out;
}
