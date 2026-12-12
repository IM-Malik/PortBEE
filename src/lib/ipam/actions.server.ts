import { contains, parseCidr, type Cidr } from "./cidr";
import { nestAll } from "./nest";
import { ipToInt } from "@/lib/subnet/parse";
import { FEATURES, hasRoom, isLocked, lockedMessage, subnetLimitMessage } from "../edition";
import { currentLimits, requireFeature } from "../license/store.server";
import { backupCurrent, updateNets } from "./store.server";
import type { IpamNet } from "./types";

/** Refuses changes to a subnet past the license limit (see withinLimit). It can still be deleted. */
export async function requireUnlocked(nets: IpamNet[], id: string): Promise<void> {
  const index = nets.findIndex((row) => row.id === id);
  const limits = await currentLimits();
  if (index >= 0 && isLocked(index, limits.subnets))
    throw new Error(lockedMessage(nets[index].cidr, limits));
}

export async function addNet(input: {
  cidr: string;
  name: string;
  vlan: string;
  relation: "none" | "child" | "parent";
  otherId?: string;
}): Promise<IpamNet[]> {
  const parsed = parseCidr(input.cidr);
  if ("error" in parsed) throw new Error(parsed.error);
  return updateNets(async (nets) => {
    if (nets.some((row) => row.cidr === parsed.cidr))
      throw new Error("That network is already here.");
    const limits = await currentLimits();
    if (!hasRoom(limits.subnets, nets.length)) throw new Error(subnetLimitMessage(limits));

    const id = crypto.randomUUID();
    const next: IpamNet = {
      id,
      cidr: parsed.cidr,
      name: input.name,
      vlan: input.vlan,
      parentId: null,
      scannedAt: null,
      hosts: [],
    };
    return nestAll([...nets, next]);
  });
}

export async function updateNet(input: {
  id: string;
  cidr: string;
  name: string;
  vlan: string;
  parentId: string | null;
}): Promise<IpamNet[]> {
  const parsed = parseCidr(input.cidr);
  if ("error" in parsed) throw new Error(parsed.error);
  return updateNets(async (nets) => {
    const current = nets.find((row) => row.id === input.id);
    if (!current) throw new Error("That network is gone.");
    await requireUnlocked(nets, input.id);
    if (nets.some((row) => row.id !== input.id && row.cidr === parsed.cidr)) {
      throw new Error("That network is already here.");
    }
    if (input.parentId === input.id) throw new Error("A network cannot sit inside itself.");
    if (input.parentId && descendantIds(input.id, nets).has(input.parentId)) {
      throw new Error("That would put a network inside one of its own children.");
    }
    if (input.parentId) {
      const parent = nets.find((row) => row.id === input.parentId);
      if (!parent) throw new Error("Pick a parent network.");
      const parentCidr = parseCidr(parent.cidr);
      if ("error" in parentCidr || !contains(parentCidr, parsed)) {
        throw new Error("This network has to sit inside the parent.");
      }
    }
    const moved = parsed.cidr !== current.cidr;
    const hosts = current.hosts.filter((host) => !moved || addressInside(host.ip, parsed));
    const addresses = Object.fromEntries(
      Object.entries(current.addresses ?? {}).filter(([ip]) => !moved || addressInside(ip, parsed)),
    );
    return nestAll(
      nets.map((row) =>
        row.id === input.id
          ? {
              ...row,
              cidr: parsed.cidr,
              name: input.name,
              vlan: input.vlan,
              parentId: input.parentId,
              hosts,
              addresses,
            }
          : row,
      ),
    );
  });
}

/** Save a note and the reserved flag for one address. Empty note and not reserved removes the entry. */
export async function setAddress(input: {
  id: string;
  ip: string;
  note: string;
  reserved: boolean;
  /** Left out: kept as it is. */
  critical?: boolean;
}): Promise<IpamNet[]> {
  return updateNets(async (nets) => {
    const net = nets.find((row) => row.id === input.id);
    if (!net) throw new Error("That network is gone.");
    await requireUnlocked(nets, input.id);
    const cidr = parseCidr(net.cidr);
    if ("error" in cidr || !addressInside(input.ip, cidr))
      throw new Error("That address is not inside this network.");
    const addresses = { ...(net.addresses ?? {}) };
    const note = input.note.trim();
    const was = Boolean(addresses[input.ip]?.critical);
    const critical = input.critical ?? was;
    // Ticking Critical needs Advanced settings in the license; unticking it (to stop alerts)
    // always works.
    if (critical && !was) await requireFeature(FEATURES.advanced, "Critical devices");
    if (!note && !input.reserved && !critical) delete addresses[input.ip];
    else
      addresses[input.ip] = {
        note,
        reserved: input.reserved,
        ...(critical ? { critical: true } : {}),
      };
    return nets.map((row) => (row.id === input.id ? { ...row, addresses } : row));
  });
}

export type ImportSkip = { cidr: string; reason: string };

/** Add many networks at once. Bad rows and duplicates are skipped and reported, never half-added. */
export async function importNets(
  rows: { cidr: string; name: string; vlan: string }[],
): Promise<{ nets: IpamNet[]; added: number; skipped: ImportSkip[] }> {
  const skipped: ImportSkip[] = [];
  const fresh: IpamNet[] = [];
  const saved = await updateNets(async (nets) => {
    const have = new Set(nets.map((row) => row.cidr));
    // Rows past the license limit are skipped and reported like any other skipped row.
    const limits = await currentLimits();
    const room = limits.subnets === null ? Infinity : Math.max(0, limits.subnets - nets.length);
    for (const row of rows) {
      const parsed = parseCidr(row.cidr);
      if ("error" in parsed) {
        skipped.push({ cidr: row.cidr, reason: parsed.error });
        continue;
      }
      if (have.has(parsed.cidr)) {
        skipped.push({ cidr: parsed.cidr, reason: "Already in IPAM" });
        continue;
      }
      if (fresh.length >= room) {
        skipped.push({ cidr: parsed.cidr, reason: `Over the ${limits.subnets}-network limit` });
        continue;
      }
      have.add(parsed.cidr);
      fresh.push({
        id: crypto.randomUUID(),
        cidr: parsed.cidr,
        name: row.name.trim().slice(0, 80),
        vlan: row.vlan.trim().slice(0, 16),
        parentId: null,
        scannedAt: null,
        hosts: [],
      });
    }
    return fresh.length === 0 ? null : nestAll([...nets, ...fresh]);
  });
  return { nets: saved, added: fresh.length, skipped };
}

/** Replace everything with a backup. The current data is copied to data/backups first. */
export async function restoreNets(incoming: IpamNet[]): Promise<IpamNet[]> {
  // A backup bigger than the limit can only be restored if IPAM already holds that many (an older, larger setup).
  const limits = await currentLimits();
  const seenIds = new Set<string>();
  const seenCidrs = new Set<string>();
  for (const net of incoming) {
    const parsed = parseCidr(net.cidr);
    if ("error" in parsed) throw new Error(`The backup has an invalid network (${net.cidr}).`);
    if (seenIds.has(net.id)) throw new Error("The backup has the same network twice.");
    if (seenCidrs.has(parsed.cidr)) throw new Error(`The backup lists ${parsed.cidr} twice.`);
    seenIds.add(net.id);
    seenCidrs.add(parsed.cidr);
  }
  const normalized = incoming.map((net) => {
    const parsed = parseCidr(net.cidr);
    return { ...net, cidr: "error" in parsed ? net.cidr : parsed.cidr };
  });
  return updateNets(async (nets) => {
    if (
      limits.subnets !== null &&
      incoming.length > limits.subnets &&
      incoming.length > nets.length
    ) {
      throw new Error(
        `This backup has ${incoming.length} networks. The ${limits.name} allows up to ${limits.subnets}.`,
      );
    }
    await backupCurrent();
    return nestAll(normalized);
  });
}

function addressInside(ip: string, cidr: Cidr): boolean {
  const n = ipToInt(ip);
  if (cidr.prefix >= 31) return n >= cidr.start && n <= cidr.end;
  return n > cidr.start && n < cidr.end;
}

function descendantIds(id: string, nets: IpamNet[]): Set<string> {
  const out = new Set<string>();
  const walk = (parentId: string) => {
    for (const row of nets) {
      if (row.parentId !== parentId || out.has(row.id)) continue;
      out.add(row.id);
      walk(row.id);
    }
  };
  walk(id);
  return out;
}
