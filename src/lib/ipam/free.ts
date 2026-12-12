import { intToIp } from "../subnet/parse.ts";

export type Range = { start: number; end: number };

export type FreeBlock = {
  cidr: string;
  network: string;
  prefix: number;
  start: number;
  end: number;
  first: string;
  last: string;
  usable: number;
};

/**
 * Find blocks of a given size that sit inside `parent` and do not overlap anything in `occupied`.
 * Blocks are aligned the way real subnets are (a /28 starts on a multiple of 16).
 * Returns the first `limit` blocks in address order (or the last ones, with `fromEnd`), plus how
 * many there are in total.
 */
export function findFreeBlocks(
  parent: Range,
  occupied: Range[],
  prefix: number,
  limit = 12,
  fromEnd = false,
): { blocks: FreeBlock[]; total: number } {
  if (!Number.isInteger(prefix) || prefix < 1 || prefix > 32) return { blocks: [], total: 0 };
  const size = 2 ** (32 - prefix);

  // Clip to the parent, sort, and merge overlapping or touching ranges.
  const clipped = occupied
    .map((range) => ({
      start: Math.max(range.start, parent.start),
      end: Math.min(range.end, parent.end),
    }))
    .filter((range) => range.start <= range.end)
    .sort((a, b) => a.start - b.start);
  const merged: Range[] = [];
  for (const range of clipped) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end + 1) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }

  // The gaps between occupied ranges are where free blocks can live.
  const gaps: Range[] = [];
  let cursor = parent.start;
  for (const range of merged) {
    if (range.start > cursor) gaps.push({ start: cursor, end: range.start - 1 });
    cursor = Math.max(cursor, range.end + 1);
  }
  if (cursor <= parent.end) gaps.push({ start: cursor, end: parent.end });

  const block = (start: number): FreeBlock => {
    const end = start + size - 1;
    return {
      cidr: `${intToIp(start)}/${prefix}`,
      network: intToIp(start),
      prefix,
      start,
      end,
      first: intToIp(prefix >= 31 ? start : start + 1),
      last: intToIp(prefix >= 31 ? end : end - 1),
      usable: prefix >= 31 ? size : size - 2,
    };
  };
  const blocks: FreeBlock[] = [];
  let total = 0;
  const spans = gaps.map((gap) => {
    const first = Math.ceil(gap.start / size) * size;
    const count = first > gap.end ? 0 : Math.floor((gap.end - first + 1) / size);
    total += count;
    return { first, count };
  });
  if (fromEnd) {
    // The last blocks, walking back from the end; shown in address order.
    for (let g = spans.length - 1; g >= 0 && blocks.length < limit; g--) {
      for (let k = spans[g].count - 1; k >= 0 && blocks.length < limit; k--)
        blocks.push(block(spans[g].first + k * size));
    }
    blocks.reverse();
  } else {
    for (const span of spans) {
      for (let k = 0; k < span.count && blocks.length < limit; k++)
        blocks.push(block(span.first + k * size));
    }
  }
  return { blocks, total };
}

export type BlockCheck =
  /** Not a subnet of this network (outside it, or the whole network itself). */
  | { status: "outside" }
  /** Overlaps subnets already in IPAM, and/or holds addresses that are in use. */
  | { status: "taken"; overlaps: { cidr: string; name: string }[]; used: string[] }
  | { status: "free" };

/**
 * Is one particular block free inside `parent`? `children` are the subnets already in it, `used`
 * the addresses known to be in use (answered a scan, or reserved).
 */
export function checkBlock(
  parent: Range,
  candidate: Range,
  children: { cidr: string; name: string; start: number; end: number }[],
  used: number[],
): BlockCheck {
  const inside = candidate.start >= parent.start && candidate.end <= parent.end;
  const whole = candidate.start === parent.start && candidate.end === parent.end;
  if (!inside || whole) return { status: "outside" };
  const overlaps = children
    .filter((child) => child.start <= candidate.end && child.end >= candidate.start)
    .sort((a, b) => a.start - b.start)
    .map((child) => ({ cidr: child.cidr, name: child.name }));
  const inUse = [...new Set(used.filter((ip) => ip >= candidate.start && ip <= candidate.end))]
    .sort((a, b) => a - b)
    .map(intToIp);
  return overlaps.length || inUse.length
    ? { status: "taken", overlaps, used: inUse }
    : { status: "free" };
}
