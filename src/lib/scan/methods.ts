/**
 * How a scan decides an address is in use (IPAM and Subnet Scan, Advanced settings). An address
 * that doesn't answer ping isn't necessarily free: ICMP is often blocked (Windows' firewall, many
 * servers and printers), so other ways to see it can be added, or ping left out.
 */
export type ScanMethods = {
  /** Ping (ICMP echo). */
  icmp: boolean;
  /** TCP ports: only an accepted connection means the host is there (a refusal does not count). */
  tcp: number[];
  /** UDP ports: a reply, or "port unreachable" from the host, means it is there. */
  udp: number[];
  /** Listed in the ARP table of the core switches (or of the PortBee server's own network). */
  arp: boolean;
};

/** What every scan does without Advanced settings: ping only. */
export const DEFAULT_METHODS: ScanMethods = { icmp: true, tcp: [], udp: [], arp: false };

/** Suggested ports, offered as one-click choices. */
export const COMMON_TCP = [
  { port: 22, name: "SSH" },
  { port: 80, name: "HTTP" },
  { port: 443, name: "HTTPS" },
  { port: 135, name: "Windows RPC" },
  { port: 445, name: "SMB" },
  { port: 3389, name: "RDP" },
  { port: 23, name: "Telnet" },
  { port: 9100, name: "Printers" },
];
export const COMMON_UDP = [
  { port: 53, name: "DNS" },
  { port: 123, name: "NTP" },
  { port: 137, name: "NetBIOS" },
  { port: 161, name: "SNMP" },
  { port: 500, name: "IKE (VPN)" },
  { port: 1900, name: "SSDP" },
  { port: 5353, name: "mDNS" },
];

/** Most ports of each kind a scan may try per address, so a scan stays reasonable. */
export const MAX_PORTS = 10;

// How long each check waits for an address that doesn't answer. Used by the scan and the estimate.
export const ICMP_WAIT_MS = 1000;
export const TCP_WAIT_MS = 800;
export const UDP_WAIT_MS = 1200;
/** Addresses checked at the same time. */
export const SCAN_PARALLEL = 32;
/** Signing in to the core switches for their ARP tables, roughly. */
const ARP_READ_MS = 6000;

export function cleanPorts(list: unknown): number[] {
  if (!Array.isArray(list)) return [];
  const ports = list
    .map(Number)
    .filter((port) => Number.isInteger(port) && port >= 1 && port <= 65535);
  return [...new Set(ports)].sort((a, b) => a - b).slice(0, MAX_PORTS);
}

/** Reads saved or sent methods, keeping only what makes sense. Falls back to ping only. */
export function cleanMethods(value: unknown): ScanMethods {
  if (!value || typeof value !== "object") return { ...DEFAULT_METHODS };
  const raw = value as Partial<ScanMethods>;
  const out: ScanMethods = {
    icmp: raw.icmp !== false,
    tcp: cleanPorts(raw.tcp),
    udp: cleanPorts(raw.udp),
    arp: raw.arp === true,
  };
  // A scan needs at least one way to check.
  if (!out.icmp && !out.tcp.length && !out.udp.length && !out.arp) out.icmp = true;
  return out;
}

export function sameMethods(a: ScanMethods, b: ScanMethods): boolean {
  return (
    a.icmp === b.icmp &&
    a.arp === b.arp &&
    a.tcp.join() === b.tcp.join() &&
    a.udp.join() === b.udp.join()
  );
}

/** "ICMP + TCP 443, 3389 + ARP". */
export function describeMethods(methods: ScanMethods): string {
  const parts: string[] = [];
  if (methods.icmp) parts.push("ICMP");
  if (methods.tcp.length) parts.push(`TCP ${methods.tcp.join(", ")}`);
  if (methods.udp.length) parts.push(`UDP ${methods.udp.join(", ")}`);
  if (methods.arp) parts.push("ARP");
  return parts.join(" + ") || "ICMP";
}

/**
 * The longest a scan of `addresses` addresses should take with these methods: as if nothing
 * answered (each check waits its full time). Checks on one address run at the same time, so an
 * address costs as long as its slowest check; addresses run SCAN_PARALLEL at a time.
 */
export function estimateMs(addresses: number, methods: ScanMethods): number {
  const perAddress = Math.max(
    methods.icmp ? ICMP_WAIT_MS : 0,
    methods.tcp.length ? TCP_WAIT_MS : 0,
    methods.udp.length ? UDP_WAIT_MS : 0,
    100,
  );
  const rounds = Math.ceil(Math.max(0, addresses) / SCAN_PARALLEL);
  return rounds * perAddress + (methods.arp ? ARP_READ_MS : 0);
}

/** "about 9 s", "about 2 min". */
export function durationText(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 90) return `about ${seconds} s`;
  return `about ${Math.round(seconds / 60)} min`;
}
