import type { PortSecurityPort } from "./types";

/**
 * Lays a switch's ports out the way the hardware looks: one faceplate per stack member, with
 * the ports in modules (module 0 is the front ports, modules 1+ the uplink slots). Like most
 * switches, odd-numbered ports are on the top row and even-numbered ports below them.
 *
 *   GigabitEthernet2/0/14  → member 2, module 0, port 14
 *   TenGigabitEthernet1/1/3 → member 1, module 1 (uplinks), port 3
 *   FastEthernet0/7        → no stack: module 0, port 7
 *
 * Anything else (Port-channel1, Vlan10, Ap1/0/1 …) isn't a socket on the front: those are
 * returned in `others`.
 */

export type Socket = {
  number: number;
  /** null: a port number between ones the switch reported, drawn as an empty socket. */
  port: PortSecurityPort | null;
};

export type Block = {
  module: number;
  /** Fibre/SFP-style ports (uplink modules, or 10G and faster). Drawn narrower. */
  sfp: boolean;
  sockets: Socket[];
};

export type Faceplate = {
  /** The stack member, or null for a switch that isn't stacked. */
  member: number | null;
  blocks: Block[];
};

const FAST_PREFIX = /^(te|tw|twe|fo|hu|tengig|twentyfive|forty|hundred|fiftyg|fif)/i;

export function placeOf(
  name: string,
): { member: number | null; module: number; number: number; prefix: string } | null {
  const three = name.match(/^([A-Za-z][A-Za-z-]*?)(\d+)\/(\d+)\/(\d+)$/);
  if (three)
    return {
      prefix: three[1],
      member: Number(three[2]),
      module: Number(three[3]),
      number: Number(three[4]),
    };
  const two = name.match(/^([A-Za-z][A-Za-z-]*?)(\d+)\/(\d+)$/);
  if (two) return { prefix: two[1], member: null, module: Number(two[2]), number: Number(two[3]) };
  return null;
}

/** Interfaces that are never a socket on the front, even with a slot/port-looking name. */
const VIRTUAL = /^(po|port-channel|vl|vlan|lo|loopback|tu|tunnel|ap|nu|null|bdi|mgmt)/i;

export function faceplates(
  ports: PortSecurityPort[],
  members: number[] = [],
): { plates: Faceplate[]; others: PortSecurityPort[] } {
  const others: PortSecurityPort[] = [];
  // member → module → number → port (the first one reported wins)
  const byMember = new Map<
    number | null,
    Map<number, { sfp: boolean; ports: Map<number, PortSecurityPort> }>
  >();
  for (const member of members) byMember.set(member, new Map());
  for (const port of ports) {
    const place = VIRTUAL.test(port.interface) ? null : placeOf(port.interface);
    if (!place || place.number < 1 || place.number > 128) {
      others.push(port);
      continue;
    }
    // A switch listed as a stack keeps its plain "Gi0/1" names on member 1's faceplate.
    const member = place.member ?? (members.length ? members[0] : null);
    let modules = byMember.get(member);
    if (!modules) byMember.set(member, (modules = new Map()));
    let block = modules.get(place.module);
    if (!block) modules.set(place.module, (block = { sfp: false, ports: new Map() }));
    if ((place.member !== null && place.module > 0) || FAST_PREFIX.test(place.prefix))
      block.sfp = true;
    if (!block.ports.has(place.number)) block.ports.set(place.number, port);
  }
  const plates: Faceplate[] = [...byMember.entries()]
    .sort(([a], [b]) => (a ?? 0) - (b ?? 0))
    .map(([member, modules]) => ({
      member,
      blocks: [...modules.entries()]
        .sort(([a], [b]) => a - b)
        .map(([module, block]) => {
          const highest = Math.max(...block.ports.keys());
          // Rounded up to even so the bottom row is never one short.
          const count = highest > 1 ? highest + (highest % 2) : 1;
          return {
            module,
            sfp: block.sfp,
            sockets: Array.from({ length: count }, (_, index) => ({
              number: index + 1,
              port: block.ports.get(index + 1) ?? null,
            })),
          };
        }),
    }));
  return { plates, others };
}

/** Columns of [top, bottom] sockets: odd numbers on top, even below. A block of one port is one column. */
export function columnsOf(block: Block): [Socket, Socket | null][] {
  const columns: [Socket, Socket | null][] = [];
  for (let index = 0; index < block.sockets.length; index += 2)
    columns.push([block.sockets[index], block.sockets[index + 1] ?? null]);
  return columns;
}
