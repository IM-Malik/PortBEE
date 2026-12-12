import { throwIfAborted } from "@/lib/abort.server";
import { lookupHostname } from "@/lib/probe/hostname.server";
import { readArpTable } from "@/lib/probe/ping.server";
import { checkAddress } from "@/lib/scan/probe.server";
import { SCAN_PARALLEL } from "@/lib/scan/methods";
import { FEATURES } from "@/lib/edition";
import { hasFeature } from "@/lib/license/store.server";
import { methodsFor } from "./settings.server";
import { switchArp } from "@/lib/probe/switch-arp.server";
import { canScan, parseCidr, usableIps } from "./cidr";
import { requireUnlocked } from "./actions.server";
import { loadNets, updateNets } from "./store.server";
import { ipOrder } from "./stats.ts";
import type { IpamHost, IpamNet } from "./types";

export async function scanNet(
  id: string,
  login: ((ip: string) => { username: string; password: string } | null) | null = null,
  signal?: AbortSignal,
): Promise<IpamNet> {
  const nets = await loadNets();
  const net = nets.find((row) => row.id === id);
  if (!net) throw new Error("That network is gone.");
  await requireUnlocked(nets, id);
  if (nets.some((row) => row.parentId === id)) {
    throw new Error("Scan the smaller networks under this one.");
  }
  const cidr = parseCidr(net.cidr);
  if ("error" in cidr) throw new Error(cidr.error);
  if (!canScan(cidr))
    throw new Error("That network is too big to ping. Add smaller networks under it.");

  const ips = usableIps(cidr);
  const methods = await methodsFor(net, await hasFeature(FEATURES.advanced));
  // Cancel stops handing out new addresses to check, and nothing is saved.
  const checked = await mapPool(
    ips,
    SCAN_PARALLEL,
    async (ip) => ({ ip, foundBy: (await checkAddress(ip, methods)).foundBy }),
    signal,
  );
  throwIfAborted(signal);
  const arp = await readArpTable();
  const remote = await switchArp(login);
  throwIfAborted(signal);
  for (const [ip, mac] of remote) {
    if (!arp.has(ip)) arp.set(ip, mac);
  }
  // ARP (Advanced settings): an address in the core switches' (or this server's) ARP table is in
  // use, even when it answers nothing else.
  const pinged = checked.map((row) => {
    const foundBy = row.foundBy ?? (methods.arp && arp.has(row.ip) ? "ARP" : null);
    return { ip: row.ip, ok: foundBy !== null, foundBy };
  });
  const upIps = pinged.filter((row) => row.ok).map((row) => row.ip);
  const names = await mapPool(
    upIps,
    16,
    async (ip) => ({ ip, hostname: await lookupHostname(ip) }),
    signal,
  );
  throwIfAborted(signal);
  const nameOf = new Map(names.map((row) => [row.ip, row.hostname]));

  const now = new Date().toISOString();
  const byIp = new Map(net.hosts.map((host) => [host.ip, host]));
  const wasUp = new Set(net.hosts.filter((host) => host.status === "up").map((host) => host.ip));
  for (const result of pinged) {
    const prev = byIp.get(result.ip);
    if (result.ok) {
      byIp.set(result.ip, {
        ip: result.ip,
        status: "up",
        hostname: nameOf.get(result.ip) ?? prev?.hostname ?? null,
        mac: arp.get(result.ip) ?? prev?.mac ?? null,
        seenAt: now,
        lastUpAt: now,
        foundBy: result.foundBy,
      });
    } else if (prev) {
      byIp.set(result.ip, {
        ...prev,
        status: "down",
        seenAt: now,
        // Older saved data had no lastUpAt; the old seenAt was the last scan where it was up.
        lastUpAt: prev.lastUpAt ?? (prev.status === "up" ? prev.seenAt : null),
      });
    }
  }
  const hosts: IpamHost[] = [...byIp.values()].sort((a, b) => ipOrder(a.ip) - ipOrder(b.ip));
  const isUp = new Set(upIps);
  // The first scan has nothing to compare with, so it reports no changes.
  const changes = net.scannedAt
    ? {
        since: net.scannedAt,
        appeared: upIps.filter((ip) => !wasUp.has(ip)).sort((a, b) => ipOrder(a) - ipOrder(b)),
        disappeared: [...wasUp]
          .filter((ip) => !isUp.has(ip))
          .sort((a, b) => ipOrder(a) - ipOrder(b)),
      }
    : null;
  // Saved into the data as it is now, not as it was when the scan began: a scan takes a while, and
  // edits made meanwhile (another subnet, a note, a scheduled scan) must not be undone.
  let next: IpamNet | null = null;
  await updateNets((latest) => {
    const current = latest.find((row) => row.id === id);
    if (!current) throw new Error("That network was deleted during the scan.");
    const saved: IpamNet = { ...current, hosts, scannedAt: now, changes };
    next = saved;
    return latest.map((row) => (row.id === id ? saved : row));
  });
  return next!;
}

async function mapPool<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let index = 0;
  async function worker() {
    while (index < items.length && !signal?.aborted) {
      const current = index++;
      out[current] = await fn(items[current]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return out;
}
