import { intToIp } from "../subnet/parse.ts";
import { parseCidr, type Cidr } from "./cidr.ts";
import type { IpamNet } from "./types.ts";

/**
 * The horizontal "address-space strips" view of IPAM: one row per level, in address order,
 * with the unused space between subnets shown as free blocks.
 */

export type StripNet = { kind: "net"; net: IpamNet; cidr: Cidr | null; weight: number };
export type StripFree = {
  kind: "free";
  /** First and last address of the gap. */
  start: number;
  end: number;
  first: string;
  last: string;
  size: number;
  /** The biggest properly aligned subnet that fits in the gap, offered when the gap is clicked. */
  suggest: string | null;
  weight: number;
};
export type StripItem = StripNet | StripFree;

export type StripRow = {
  /** The network these are inside, or null for the top row. */
  parent: IpamNet | null;
  parentCidr: Cidr | null;
  items: StripItem[];
};

const parsed = (net: IpamNet): Cidr | null => {
  const result = parseCidr(net.cidr);
  return "error" in result ? null : result;
};

/** Widths are evened out (by powers of two), so a /24 stays readable next to a /16. */
export function weightOf(size: number): number {
  return Math.max(1, Math.log2(Math.max(1, size)) - 4);
}

export function isRoot(net: IpamNet, nets: IpamNet[]): boolean {
  return !net.parentId || !nets.some((row) => row.id === net.parentId);
}

/** Networks in address order; ones whose CIDR cannot be read go last. */
function inOrder(list: IpamNet[]): StripNet[] {
  return list
    .map((net) => {
      const cidr = parsed(net);
      return { kind: "net" as const, net, cidr, weight: weightOf(cidr?.size ?? 1) };
    })
    .sort(
      (a, b) =>
        (a.cidr?.start ?? Infinity) - (b.cidr?.start ?? Infinity) ||
        (a.cidr?.prefix ?? 0) - (b.cidr?.prefix ?? 0),
    );
}

/** The largest aligned block inside [start, end], e.g. 10.0.4.0–10.0.7.255 → 10.0.4.0/22. */
export function largestBlock(start: number, end: number): string | null {
  for (let prefix = 8; prefix <= 32; prefix++) {
    const size = 2 ** (32 - prefix);
    const first = Math.ceil(start / size) * size;
    if (first + size - 1 <= end) return `${intToIp(first)}/${prefix}`;
  }
  return null;
}

function freeItem(start: number, end: number): StripFree {
  const size = end - start + 1;
  return {
    kind: "free",
    start,
    end,
    first: intToIp(start),
    last: intToIp(end),
    size,
    suggest: largestBlock(start, end),
    weight: Math.max(0.8, weightOf(size) * 0.6),
  };
}

/** The children of `parent` in address order, with the gaps between them. */
export function childStrip(parent: IpamNet, nets: IpamNet[]): StripItem[] {
  const range = parsed(parent);
  const kids = inOrder(nets.filter((row) => row.parentId === parent.id));
  if (!range) return kids;
  const items: StripItem[] = [];
  let cursor = range.start;
  for (const kid of kids) {
    if (kid.cidr) {
      if (kid.cidr.start > cursor) items.push(freeItem(cursor, kid.cidr.start - 1));
      cursor = Math.max(cursor, kid.cidr.end + 1);
    }
    items.push(kid);
  }
  if (kids.length && cursor <= range.end) items.push(freeItem(cursor, range.end));
  return items;
}

/** From the top-level network down to `id`. */
export function pathTo(id: string | null, nets: IpamNet[]): IpamNet[] {
  const path: IpamNet[] = [];
  let current = nets.find((row) => row.id === id) ?? null;
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    path.unshift(current);
    const parentId: string | null = current.parentId;
    current = parentId ? (nets.find((row) => row.id === parentId) ?? null) : null;
  }
  return path;
}

/** The rows to draw: the top level, then what is inside each network on the path to the selection. */
export function stripRows(selectedId: string | null, nets: IpamNet[]): StripRow[] {
  const rows: StripRow[] = [
    { parent: null, parentCidr: null, items: inOrder(nets.filter((net) => isRoot(net, nets))) },
  ];
  for (const net of pathTo(selectedId, nets)) {
    if (!nets.some((row) => row.parentId === net.id)) break;
    rows.push({ parent: net, parentCidr: parsed(net), items: childStrip(net, nets) });
  }
  return rows;
}

/** "1,024" / "28.7K" / "1.2M": a short address count for small blocks. */
export function shortCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 100_000) return `${Math.round(n / 1000)}K`;
  return n.toLocaleString("en-US");
}

/** Where each child sits inside the parent, as left/width percentages, for the to-scale bar. */
export function scaleMarks(row: StripRow): { id: string; left: number; width: number }[] {
  if (!row.parentCidr) return [];
  const total = row.parentCidr.size;
  return row.items
    .filter((item): item is StripNet => item.kind === "net" && item.cidr !== null)
    .map((item) => ({
      id: item.net.id,
      left: ((item.cidr!.start - row.parentCidr!.start) / total) * 100,
      width: (item.cidr!.size / total) * 100,
    }));
}
