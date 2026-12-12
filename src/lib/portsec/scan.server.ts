import { Client } from "ssh2";
import { throwIfAborted } from "../abort.server.ts";
import { connectSwitch } from "../ssh/options.ts";
import { parseSwitchLine, type DeviceLine } from "../switches/parse.ts";
import { supports } from "../vendors/catalog.ts";
import type { ChannelMember, PortMac, PortSecurityPort, PortSecuritySwitch } from "./types.ts";
import { NO_LOGIN } from "../devices/logins.server.ts";

/** `loginOf`: who signs in to each switch. A switch with no login is listed with an error. */
export async function scanPortSecurity(
  lines: string[],
  loginOf: (ip: string) => { username: string; password: string } | null,
  signal?: AbortSignal,
): Promise<{ switches: PortSecuritySwitch[] }> {
  const targets = lines
    .map(parseSwitchLine)
    .filter((row): row is DeviceLine => row !== null && supports(row.vendor, "portSecurity"));
  if (targets.length === 0)
    throw new Error("Select at least one switch that Port Inspector supports.");

  const switches: PortSecuritySwitch[] = [];
  for (const target of targets) {
    // Cancel was pressed: do not open any more connections.
    if (signal?.aborted) break;
    const login = loginOf(target.ip);
    switches.push(
      await scanSwitch(
        target.ip,
        target.name,
        login?.username ?? "",
        login?.password ?? "",
        signal,
      ),
    );
  }
  return { switches };
}

async function scanSwitch(
  switchIp: string,
  configuredName: string,
  username: string,
  password: string,
  signal?: AbortSignal,
): Promise<PortSecuritySwitch> {
  let session: SshSession | null = null;
  try {
    if (!username || !password) throw new Error(NO_LOGIN);
    throwIfAborted(signal);
    session = await openSession(switchIp, username, password, signal);
    const text = await session.run([
      "show switch",
      "show port-security",
      "show port-security address",
      "show interfaces status",
      "show interfaces status err-disabled",
      // Logical interfaces: VLAN interfaces (SVIs), port-channels, loopbacks, and trunks.
      "show interfaces description",
      "show ip interface brief",
      "show etherchannel summary",
      "show interfaces trunk",
      "show running-config | include ^interface|switchport|^ ip address|^ description|^ shutdown|channel-group|^ standby|^ vrrp",
      ...(configuredName ? [] : ["show running-config | include ^hostname"]),
    ]);
    let switchName = configuredName || switchIp;
    if (!configuredName) {
      const match = text.match(/hostname\s+(\S+)/i);
      if (match) switchName = match[1];
    }
    const ports = parsePortSecurity(text);
    const members = parseStack(text);
    return {
      switchIp,
      switchName,
      ok: true,
      error: null,
      ports,
      members,
      raw: ports.length === 0 ? clip(text) : null,
    };
  } catch (error) {
    return {
      switchIp,
      switchName: configuredName || switchIp,
      ok: false,
      error: error instanceof Error ? error.message : "SSH failed",
      ports: [],
      members: [],
      raw: null,
    };
  } finally {
    session?.close();
  }
}

export function parsePortSecurity(text: string): PortSecurityPort[] {
  const clean = text.replace(/\r/g, "");
  const summary = parseSummary(clean);
  const fromConfig = parseRunningConfig(clean);
  const macs = parseAddresses(clean);
  const status = parseInterfaceStatus(clean);
  const errors = parseErrDisabled(clean);

  const ports = new Map<string, PortSecurityPort>();
  for (const row of [...fromConfig, ...summary]) {
    const key = normPort(row.interface);
    const existing = ports.get(key);
    ports.set(
      key,
      existing ? { ...existing, ...row, macs: existing.macs, status: existing.status } : row,
    );
  }
  for (const [key, list] of macs) {
    const port = ports.get(key);
    if (!port) continue;
    port.macs = list;
    port.stickyMacs = list.filter((item) => item.type === "sticky").length;
    if (port.currentMacs < list.length) port.currentMacs = list.length;
  }
  // Every port the switch lists, with or without port security.
  for (const [key, value] of status) {
    let port = ports.get(key);
    if (!port) {
      port = { ...blank(value.name, 0, 0, "-", 0), secured: false, violationMode: "" };
      ports.set(key, port);
    }
    port.status = value.status;
    port.description = value.description;
    port.vlan = value.vlan;
  }
  for (const [key, reason] of errors) {
    let port = ports.get(key);
    if (!port) {
      port = { ...blank(key, 0, 0, "-", 0), secured: false, violationMode: "" };
      ports.set(key, port);
    }
    port.errDisabled = true;
    port.errReason = reason;
    port.status = "err-disabled";
  }
  for (const port of ports.values()) {
    port.member = stackMember(port.interface);
    if (port.secured && !port.status && !port.errDisabled)
      port.status = port.macs.length > 0 ? "secure" : "configured";
  }
  addLogical(clean, ports);
  return [...ports.values()].sort(
    (a, b) =>
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      (a.member ?? 0) - (b.member ?? 0) ||
      a.interface.localeCompare(b.interface, undefined, { numeric: true }),
  );
}

const KIND_ORDER: Record<PortSecurityPort["kind"], number> = {
  physical: 0,
  "port-channel": 1,
  vlan: 2,
  logical: 3,
};

export function kindOf(name: string): PortSecurityPort["kind"] {
  if (/^(po|port-channel)\d/i.test(name)) return "port-channel";
  if (/^(vl|vlan)\d/i.test(name)) return "vlan";
  if (/^(lo|loopback|tu|tunnel|bdi|nve)\d/i.test(name)) return "logical";
  return "physical";
}

/** A port line's interface name: letters, then numbers with / . : (Gi1/0/1, Po1, Vlan10, Tu0.5). */
const IFACE = "([A-Za-z][\\w./:-]*\\d[\\w./:-]*)";

/**
 * Port-channels, VLAN interfaces, loopbacks and tunnels, and what the switch says about every
 * interface's VLANs: trunk or access, native and allowed VLANs, the port-channel a port is in, and
 * layer 3 addresses. From show interfaces description, show ip interface brief, show etherchannel
 * summary, show interfaces trunk and the interface lines of the running config. A logical
 * interface missing from show interfaces status (VLAN interfaces never are in it) is added.
 */
function addLogical(text: string, ports: Map<string, PortSecurityPort>) {
  const descriptions = parseDescriptions(text);
  const brief = parseIpBrief(text);
  const channels = parseEtherchannel(text);
  const trunks = parseTrunks(text);
  const config = parseInterfaceConfig(text);

  // Logical interfaces the status table leaves out.
  const names = new Map<string, string>();
  for (const map of [descriptions, brief, config] as Map<string, { name: string }>[])
    for (const [key, value] of map) if (!names.has(key)) names.set(key, value.name);
  for (const channel of channels.values()) {
    const key = normPort(channel.name);
    if (!names.has(key)) names.set(key, channel.name);
  }
  for (const [key, name] of names) {
    if (ports.has(key) || kindOf(name) === "physical") continue;
    if (descriptions.get(key)?.status === "deleted") continue;
    ports.set(key, { ...blank(name, 0, 0, "-", 0), secured: false, violationMode: "" });
  }

  // Which port-channel each member port is in.
  const memberOf = new Map<string, string>();
  for (const channel of channels.values())
    for (const member of channel.members)
      memberOf.set(normPort(member.interface), fullInterface(channel.name));

  for (const [key, port] of ports) {
    port.kind = kindOf(port.interface);
    const said = descriptions.get(key);
    const ip = brief.get(key);
    const conf = config.get(key);
    const trunk = trunks.get(key);
    if (!port.description) port.description = said?.description || conf?.description || "";

    if (port.kind !== "physical") {
      port.lineProtocol = said?.protocol ?? ip?.protocol ?? null;
      // Logical interfaces have no row in show interfaces status (VLAN interfaces never do).
      if (!port.status) {
        const admin = said?.status ?? ip?.status ?? null;
        port.status =
          admin === null
            ? conf?.shutdown
              ? "disabled"
              : null
            : /admin/.test(admin)
              ? "disabled"
              : admin === "up" && port.lineProtocol === "up"
                ? "connected"
                : "notconnect";
      }
    }
    if (port.kind === "vlan" && !port.vlan) port.vlan = port.interface.replace(/^\D+/, "");

    port.addresses = conf?.addresses.length
      ? conf.addresses
      : ip && ip.address !== "unassigned"
        ? [ip.address]
        : [];
    port.virtualIps = conf?.virtualIps ?? [];

    // Trunk or access. show interfaces trunk lists the trunks that are up; the config covers the rest.
    const trunking =
      trunk?.status === "trunking" || port.vlan === "trunk" || conf?.mode === "trunk";
    port.mode = trunking
      ? "trunk"
      : port.vlan === "routed" || conf?.mode === "routed"
        ? "routed"
        : conf?.mode === "access" || /^\d+$/.test(port.vlan)
          ? port.kind === "vlan"
            ? null
            : "access"
          : null;
    if (port.mode === "access" && conf?.accessVlan && !/^\d+$/.test(port.vlan))
      port.vlan = conf.accessVlan;
    if (port.mode === "trunk") {
      port.nativeVlan = trunk?.native ?? conf?.nativeVlan ?? "1";
      port.allowedVlans = trunk?.allowed ?? conf?.allowedVlans ?? "1-4094";
      port.forwardingVlans = trunk?.forwarding ?? null;
    }

    const channel = port.kind === "port-channel" ? channels.get(key) : undefined;
    if (channel) {
      port.channelMembers = channel.members.map((member) => ({
        ...member,
        interface: fullInterface(member.interface),
      }));
      port.channelProtocol = channel.protocol;
      if (!port.status) port.status = channel.inUse ? "connected" : "notconnect";
    }
    port.channelGroup = memberOf.get(key) ?? conf?.channelGroup ?? null;
    if (port.kind === "port-channel" && !port.channelProtocol) {
      const member = [...config.values()].find(
        (item) => item.channelGroup && normPort(item.channelGroup) === key,
      );
      port.channelProtocol = member?.channelProtocol ?? null;
    }
  }
}

type Described = { name: string; status: string; protocol: "up" | "down"; description: string };

/** show interfaces description: Interface, Status (up, down, admin down), Protocol, Description. */
function parseDescriptions(text: string): Map<string, Described> {
  const map = new Map<string, Described>();
  const re = new RegExp(
    `^\\s*${IFACE}\\s+(up|down|admin down|administratively down|deleted)\\s+(up|down)(?:\\s+(.*?))?\\s*$`,
    "i",
  );
  for (const line of text.split("\n")) {
    const match = line.match(re);
    if (!match) continue;
    map.set(normPort(match[1]), {
      name: match[1],
      status: match[2].toLowerCase(),
      protocol: match[3].toLowerCase() as "up" | "down",
      description: (match[4] ?? "").trim(),
    });
  }
  return map;
}

type Brief = { name: string; address: string; status: string; protocol: "up" | "down" };

/** show ip interface brief: Interface, IP-Address, OK?, Method, Status, Protocol. */
function parseIpBrief(text: string): Map<string, Brief> {
  const map = new Map<string, Brief>();
  const re = new RegExp(
    `^\\s*${IFACE}\\s+(\\d+\\.\\d+\\.\\d+\\.\\d+|unassigned)\\s+(?:YES|NO)\\s+\\S+\\s+(up|down|administratively down|deleted)\\s+(up|down)\\s*$`,
    "i",
  );
  for (const line of text.split("\n")) {
    const match = line.match(re);
    if (!match) continue;
    map.set(normPort(match[1]), {
      name: match[1],
      address: match[2],
      status: match[3].toLowerCase(),
      protocol: match[4].toLowerCase() as "up" | "down",
    });
  }
  return map;
}

type Channel = { name: string; protocol: string; inUse: boolean; members: ChannelMember[] };

const MEMBER_FLAGS: Record<string, string> = {
  P: "Bundled",
  p: "Bundled",
  D: "Down",
  s: "Suspended",
  I: "Stand-alone",
  H: "Hot-standby",
  w: "Waiting",
  u: "Unsuitable",
  r: "Removed",
  M: "Not in use (minimum links)",
};

/**
 * show etherchannel summary:
 *   1      Po1(SU)         LACP        Gi1/0/49(P) Gi2/0/49(P)
 * Long member lists go on to the next lines, indented.
 */
function parseEtherchannel(text: string): Map<string, Channel> {
  const map = new Map<string, Channel>();
  const memberRe = /([A-Za-z][\w./-]*\d)\((\w+)\)/g;
  const members = (list: string): ChannelMember[] =>
    [...list.matchAll(memberRe)].map((match) => ({
      interface: match[1],
      state: MEMBER_FLAGS[match[2]] ?? match[2],
      bundled: match[2] === "P" || match[2] === "p",
    }));
  let last: Channel | null = null;
  for (const line of text.split("\n")) {
    const group = line.match(/^\s*\d+\s+(Po\d+)\(([A-Za-z]+)\)\s+(\S+)\s*(.*)$/);
    if (group) {
      last = {
        name: group[1],
        protocol: group[3] === "-" ? "On (static)" : group[3],
        inUse: group[2].includes("U"),
        members: members(group[4]),
      };
      map.set(normPort(group[1]), last);
      continue;
    }
    if (last && /^\s+(?:[A-Za-z][\w./-]*\d\(\w+\)\s*)+$/.test(line)) {
      last.members.push(...members(line));
      continue;
    }
    last = null;
  }
  return map;
}

type Trunk = {
  status: string;
  native: string;
  allowed: string | null;
  forwarding: string | null;
};

/**
 * show interfaces trunk: the trunks with their native VLAN, then three lists per port: VLANs
 * allowed, allowed and active, and forwarding (not pruned). Long lists go on to the next lines.
 */
function parseTrunks(text: string): Map<string, Trunk> {
  const map = new Map<string, Trunk>();
  let section: "mode" | "allowed" | "active" | "forwarding" | null = null;
  let last: { key: string; field: "allowed" | "forwarding" } | null = null;
  const rowRe = new RegExp(`^\\s*${IFACE}\\s+(\\S+)\\s+(\\S+)\\s+(\\S+)\\s+(\\d+)\\s*$`);
  const listRe = new RegExp(`^\\s*${IFACE}\\s+([\\d,-]+|none)\\s*$`, "i");
  for (const line of text.split("\n")) {
    if (/^\S+[#>]/.test(line)) section = null;
    else if (/^Port\s+Mode\s+Encapsulation/i.test(line)) section = "mode";
    else if (/^Port\s+Vlans allowed on trunk/i.test(line)) section = "allowed";
    else if (/^Port\s+Vlans allowed and active/i.test(line)) section = "active";
    else if (/^Port\s+Vlans in spanning tree forwarding/i.test(line)) section = "forwarding";
    else if (section === "mode") {
      const match = line.match(rowRe);
      if (match)
        map.set(normPort(match[1]), {
          status: match[4].toLowerCase(),
          native: match[5],
          allowed: null,
          forwarding: null,
        });
      continue;
    } else if (section === "allowed" || section === "forwarding") {
      const match = line.match(listRe);
      const field = section;
      if (match) {
        const key = normPort(match[1]);
        const trunk = map.get(key);
        if (trunk) trunk[field] = match[2].toLowerCase();
        last = trunk ? { key, field } : null;
        continue;
      }
      const more = line.match(/^\s+([\d,-]+)\s*$/);
      const trunk = last ? map.get(last.key) : undefined;
      if (more && last && trunk?.[last.field]) {
        const before = trunk[last.field]!;
        trunk[last.field] = before.endsWith(",") ? before + more[1] : `${before},${more[1]}`;
        continue;
      }
    }
    last = null;
  }
  return map;
}

type InterfaceConfig = {
  name: string;
  description: string;
  addresses: string[];
  virtualIps: string[];
  shutdown: boolean;
  mode: "access" | "trunk" | "routed" | null;
  accessVlan: string | null;
  nativeVlan: string | null;
  allowedVlans: string | null;
  channelGroup: string | null;
  channelProtocol: string | null;
};

function prefixOf(mask: string): number | null {
  const parts = mask.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !(part >= 0 && part <= 255))) return null;
  const bits = parts.map((part) => part.toString(2).padStart(8, "0")).join("");
  return /^1*0*$/.test(bits) ? (bits.indexOf("0") === -1 ? 32 : bits.indexOf("0")) : null;
}

/** The interface lines of the running config: description, addresses, switchport and channel-group. */
function parseInterfaceConfig(text: string): Map<string, InterfaceConfig> {
  const map = new Map<string, InterfaceConfig>();
  let current: InterfaceConfig | null = null;
  for (const raw of text.split("\n")) {
    const start = raw.match(/^interface\s+(\S+)/i);
    if (start) {
      current = {
        name: start[1],
        description: "",
        addresses: [],
        virtualIps: [],
        shutdown: false,
        mode: null,
        accessVlan: null,
        nativeVlan: null,
        allowedVlans: null,
        channelGroup: null,
        channelProtocol: null,
      };
      map.set(normPort(start[1]), current);
      continue;
    }
    if (!current) continue;
    // Interface lines are indented; anything else ends the interface.
    if (!/^ \S/.test(raw)) {
      if (!/^\s*$/.test(raw)) current = null;
      continue;
    }
    const line = raw.trim();
    let match: RegExpMatchArray | null;
    if ((match = line.match(/^description\s+(.+)$/i))) current.description = match[1].trim();
    else if (
      (match = line.match(
        /^ip address\s+(\d+\.\d+\.\d+\.\d+)\s+(\d+\.\d+\.\d+\.\d+)(\s+secondary)?/i,
      ))
    ) {
      const prefix = prefixOf(match[2]);
      current.addresses.push(
        `${match[1]}${prefix === null ? ` ${match[2]}` : `/${prefix}`}${match[3] ? " (secondary)" : ""}`,
      );
    } else if (/^ip address dhcp\b/i.test(line)) current.addresses.push("DHCP");
    else if (/^shutdown$/i.test(line)) current.shutdown = true;
    else if (/^no switchport$/i.test(line)) current.mode = "routed";
    else if ((match = line.match(/^switchport mode (access|trunk)\b/i)))
      current.mode = match[1].toLowerCase() as "access" | "trunk";
    else if ((match = line.match(/^switchport access vlan (\d+)/i))) current.accessVlan = match[1];
    else if ((match = line.match(/^switchport trunk native vlan (\d+)/i)))
      current.nativeVlan = match[1];
    else if ((match = line.match(/^switchport trunk allowed vlan (add |remove |except )?(\S+)/i))) {
      const how = (match[1] ?? "").trim().toLowerCase();
      const list = match[2].toLowerCase() === "all" ? "1-4094" : match[2].toLowerCase();
      current.allowedVlans =
        how === "add" && current.allowedVlans
          ? `${current.allowedVlans},${list}`
          : how === "remove"
            ? `${current.allowedVlans ?? "1-4094"} except ${list}`
            : how === "except"
              ? `1-4094 except ${list}`
              : list;
    } else if ((match = line.match(/^channel-group (\d+) mode (\S+)/i))) {
      current.channelGroup = `Port-channel${match[1]}`;
      const mode = match[2].toLowerCase();
      current.channelProtocol =
        mode === "active" || mode === "passive"
          ? "LACP"
          : mode === "desirable" || mode === "auto"
            ? "PAgP"
            : "On (static)";
    } else if ((match = line.match(/^standby\s+(?:(\d+)\s+)?ip\s+(\d+\.\d+\.\d+\.\d+)/i)))
      current.virtualIps.push(`${match[2]} (HSRP ${match[1] ?? "0"})`);
    else if ((match = line.match(/^vrrp\s+(\d+)\s+ip\s+(\d+\.\d+\.\d+\.\d+)/i)))
      current.virtualIps.push(`${match[2]} (VRRP ${match[1]})`);
  }
  return map;
}

function parseStack(text: string): number[] {
  const members = new Set<number>();
  for (const line of text.split(/\n/)) {
    const match = line.match(/^\*?\s*(\d+)\s+(Active|Standby|Member)\b/i);
    if (match) members.add(Number(match[1]));
  }
  return [...members].sort((a, b) => a - b);
}

function stackMember(name: string): number | null {
  const match = name.match(/(\d+)(?:\/\d+){1,2}$/);
  return match ? Number(match[1]) : null;
}

function parseSummary(text: string): PortSecurityPort[] {
  const ports: PortSecurityPort[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\n/)) {
    const match = line.match(
      /^\s*([A-Za-z][\w./-]*\d[\w./-]*)\s+(\d+)\s+(\d+)\s+(\d+)\s+(Shutdown|Restrict|Protect)\b/i,
    );
    if (!match) continue;
    const key = normPort(match[1]);
    if (seen.has(key)) continue;
    seen.add(key);
    ports.push(blank(match[1], Number(match[2]), Number(match[3]), match[5], Number(match[4])));
  }
  return ports;
}

function parseRunningConfig(text: string): PortSecurityPort[] {
  const ports: PortSecurityPort[] = [];
  let current: string | null = null;
  let lines: string[] = [];
  const flush = () => {
    if (!current) return;
    const body = lines.join("\n");
    if (/switchport port-security\b/i.test(body)) {
      const max = body.match(/switchport port-security maximum\s+(\d+)/i);
      const action = body.match(
        /switchport port-security violation\s+(shutdown|restrict|protect)/i,
      );
      const sticky = /switchport port-security mac-address sticky/i.test(body);
      const port = blank(current, max ? Number(max[1]) : 1, 0, action?.[1] ?? "Shutdown", 0);
      if (sticky) port.stickyMacs = 0;
      ports.push(port);
    }
    current = null;
    lines = [];
  };
  for (const line of text.split(/\n/)) {
    const start = line.match(/^interface\s+(\S+)/i);
    if (start) {
      flush();
      current = start[1];
      continue;
    }
    if (current) lines.push(line);
  }
  flush();
  return ports;
}

function blank(
  name: string,
  maxMacs: number,
  currentMacs: number,
  action: string,
  violations: number,
): PortSecurityPort {
  const full = fullInterface(name);
  return {
    interface: full,
    member: stackMember(full),
    status: null,
    secured: true,
    description: "",
    vlan: "",
    maxMacs,
    currentMacs,
    stickyMacs: 0,
    violationMode: action[0].toUpperCase() + action.slice(1).toLowerCase(),
    violationCount: violations,
    errDisabled: false,
    errReason: null,
    macs: [],
    kind: kindOf(full),
    mode: null,
    nativeVlan: null,
    allowedVlans: null,
    forwardingVlans: null,
    channelMembers: [],
    channelProtocol: null,
    channelGroup: null,
    addresses: [],
    virtualIps: [],
    lineProtocol: null,
  };
}

function fullInterface(raw: string): string {
  const value = raw.trim();
  const prefixes: [RegExp, string][] = [
    [/^gigabitethernet/i, "GigabitEthernet"],
    [/^gi(?=\d)/i, "GigabitEthernet"],
    [/^fastethernet/i, "FastEthernet"],
    [/^fa(?=\d)/i, "FastEthernet"],
    [/^tengigabitethernet/i, "TenGigabitEthernet"],
    [/^te(?=\d)/i, "TenGigabitEthernet"],
    [/^twentyfivegigabitethernet/i, "TwentyFiveGigE"],
    [/^twe(?=\d)/i, "TwentyFiveGigE"],
    [/^fortygigabitethernet/i, "FortyGigabitEthernet"],
    [/^fo(?=\d)/i, "FortyGigabitEthernet"],
    [/^hundredgigabitethernet/i, "HundredGigE"],
    [/^hu(?=\d)/i, "HundredGigE"],
    [/^twogigabitethernet/i, "TwoGigabitEthernet"],
    [/^tw(?=\d)/i, "TwoGigabitEthernet"],
    [/^po(?=\d)/i, "Port-channel"],
    [/^vl(?=\d)/i, "Vlan"],
    [/^lo(?=\d)/i, "Loopback"],
    [/^tu(?=\d)/i, "Tunnel"],
  ];
  for (const [pattern, full] of prefixes) {
    if (pattern.test(value)) return value.replace(pattern, full);
  }
  return value;
}

function clip(text: string): string {
  const clean = text.replace(/\r/g, "").replace(/--More--\s*/g, "");
  return clean.length > 4000 ? clean.slice(-4000) : clean;
}

function parseAddresses(text: string): Map<string, PortMac[]> {
  const map = new Map<string, PortMac[]>();
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(
      /^\s*(\d+)\s+([0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4})\s+(\S+)\s+([A-Za-z][\w./-]*\d[\w./-]*)/i,
    );
    if (!match) continue;
    const type = macType(match[3]);
    const key = normPort(match[4]);
    const list = map.get(key) ?? [];
    list.push({ mac: match[2].toLowerCase(), vlan: match[1], type });
    map.set(key, list);
  }
  return map;
}

/**
 * "show interfaces status": the Status column. Cisco shows "connected" (up), "notconnect" (no
 * link), "disabled" (shut down: admin down), "err-disabled", "inactive" (its VLAN is missing)…
 * The status must be followed by the Vlan column (a number, trunk, routed…), so a port
 * description that contains a word like "connected" is never taken for the status.
 */
function parseInterfaceStatus(
  text: string,
): Map<string, { name: string; status: string; description: string; vlan: string }> {
  const map = new Map<
    string,
    { name: string; status: string; description: string; vlan: string }
  >();
  const status =
    "connected|notconnect|disabled|err-disabled|inactive|sfpAbsent|faulty|monitoring|suspended|xcvrAbsent|noOperMem";
  const vlan = "\\d+|trunk|routed|unassigned|--";
  const re = new RegExp(
    `^\\s*([A-Za-z][\\w./-]*\\d[\\w./-]*)\\s+(.*?)(?:^|\\s)(${status})\\s+(${vlan})(?:\\s|$)`,
    "i",
  );
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(re);
    if (!match) continue;
    map.set(normPort(match[1]), {
      name: match[1],
      description: match[2].trim(),
      status: match[3].toLowerCase(),
      vlan: match[4],
    });
  }
  return map;
}

function parseErrDisabled(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z][\w./-]*\d[\w./-]*)\s+.*?err-disabled\s+(\S+)/i);
    if (!match || /^\d+$/.test(match[2])) continue;
    map.set(normPort(match[1]), match[2]);
  }
  return map;
}

function macType(raw: string): PortMac["type"] {
  const value = raw.toLowerCase();
  if (value.includes("sticky")) return "sticky";
  if (value.includes("dynamic")) return "dynamic";
  if (value.includes("static") || value.includes("configured")) return "static";
  return "other";
}

function normPort(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^gigabitethernet/, "gi")
    .replace(/^fastethernet/, "fa")
    .replace(/^tengigabitethernet/, "te")
    .replace(/^twentyfivegigabitethernet/, "twe")
    .replace(/^fortygigabitethernet/, "fo")
    .replace(/^hundredgigabitethernet/, "hu")
    .replace(/^twogigabitethernet/, "tw")
    .replace(/^port-channel/, "po")
    .replace(/^vlan/, "vl")
    .replace(/^loopback/, "lo")
    .replace(/^tunnel/, "tu");
}

type SshSession = { run: (commands: string[]) => Promise<string>; close: () => void };

async function openSession(
  host: string,
  username: string,
  password: string,
  signal?: AbortSignal,
): Promise<SshSession> {
  const conn = await connectSwitch(host, username, password, 10000);
  // Cancel closes the connection right away, which ends the shell and the wait.
  const onAbort = () => conn.end();
  signal?.addEventListener("abort", onAbort, { once: true });
  return {
    run: (commands) => runOn(conn, commands),
    close: () => {
      signal?.removeEventListener("abort", onAbort);
      conn.end();
    },
  };
}

function runOn(conn: Client, commands: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(
      () => {
        conn.end();
        reject(new Error("Timed out."));
      },
      45000 + commands.length * 8000,
    );
    conn.shell((err, stream) => {
      if (err) {
        clearTimeout(timer);
        reject(err);
        return;
      }
      stream.on("data", (chunk: Buffer) => {
        out += chunk.toString();
        if (out.endsWith("--More--") || out.endsWith("--More-- ")) stream.write(" ");
      });
      stream.on("close", () => {
        clearTimeout(timer);
        conn.end();
        resolve(out);
      });
      stream.write("terminal length 0\n");
      for (const command of commands) stream.write(`${command}\n`);
      stream.write("exit\n");
    });
  });
}
