import dgram from "node:dgram";
import net from "node:net";
import { pingHost } from "../probe/ping.server.ts";
import { type ScanMethods, TCP_WAIT_MS, UDP_WAIT_MS } from "./methods.ts";

/** What found an address: "ICMP", "TCP 443", "UDP 53" or "ARP". null: nothing did. */
export type FoundBy = string | null;

/**
 * True only when the port accepts the connection. A refusal ("closed") does not count: many
 * firewalls send it for every address behind them, even empty ones, so counting it showed
 * devices that aren't there. A timeout or "no route" means no answer.
 */
export function tcpAlive(host: string, port: number, waitMs = TCP_WAIT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let done = false;
    const finish = (alive: boolean) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(alive);
    };
    socket.setTimeout(waitMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

/** A small request each well-known UDP service answers; other ports get an empty datagram. */
export function udpPayload(port: number): Buffer {
  switch (port) {
    case 53: // DNS: a query for the root's NS records.
      return Buffer.from([
        0x50, 0x42, 0x01, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0, 0x00, 0x00, 0x02, 0x00, 0x01,
      ]);
    case 123: {
      // NTP: a client request (version 3, mode 3).
      const packet = Buffer.alloc(48);
      packet[0] = 0x1b;
      return packet;
    }
    case 137:
      // NetBIOS: a node status request for "*" (the name "*" padded and encoded as "CKAAAA…").
      return Buffer.concat([
        Buffer.from([0x50, 0x42, 0x00, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0, 0x20]),
        Buffer.from(`CK${"A".repeat(30)}`),
        Buffer.from([0x00, 0x00, 0x21, 0x00, 0x01]),
      ]);
    case 161:
      // SNMP v1 GetRequest for sysDescr.0 with the community "public". A device with another
      // community stays silent, so SNMP only finds devices that use "public".
      return Buffer.from(
        "302602010004067075626c6963a019020101020100020100300e300c06082b060102010101000500",
        "hex",
      );
    case 1900:
      return Buffer.from(
        'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: ssdp:all\r\n\r\n',
      );
    case 5353: // mDNS: a query for _services._dns-sd._udp.local.
      return Buffer.from(
        "000000000001000000000000095f7365727669636573075f646e732d7364045f756470056c6f63616c00000c0001",
        "hex",
      );
    default:
      return Buffer.alloc(0);
  }
}

/**
 * True when the host is there: something came back, or the host said the port is closed (ICMP
 * "port unreachable", seen on a connected socket as ECONNREFUSED). Silence means no answer: many
 * services only reply to a request they understand, and firewalls drop the rest.
 */
export function udpAlive(host: string, port: number, waitMs = UDP_WAIT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = dgram.createSocket(net.isIPv6(host) ? "udp6" : "udp4");
    let done = false;
    const finish = (alive: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // already closed
      }
      resolve(alive);
    };
    const timer = setTimeout(() => finish(false), waitMs);
    socket.once("message", () => finish(true));
    socket.once("error", (err: NodeJS.ErrnoException) => finish(err.code === "ECONNREFUSED"));
    socket.connect(port, host, () => {
      socket.send(udpPayload(port), (err) => {
        if (err) finish((err as NodeJS.ErrnoException).code === "ECONNREFUSED");
      });
    });
  });
}

/** Resolves with the first label whose check says yes, or null once every check says no. */
function firstYes(checks: { label: string; run: () => Promise<boolean> }[]): Promise<FoundBy> {
  if (!checks.length) return Promise.resolve(null);
  return new Promise((resolve) => {
    let left = checks.length;
    for (const check of checks) {
      check
        .run()
        .catch(() => false)
        .then((yes) => {
          if (yes) resolve(check.label);
          left -= 1;
          if (left === 0) resolve(null);
        });
    }
  });
}

/**
 * Checks one address with the chosen methods (ARP is checked by the caller, from the tables it
 * already reads). The checks run at the same time; the first answer wins.
 */
export async function checkAddress(
  ip: string,
  methods: ScanMethods,
): Promise<{ foundBy: FoundBy; ms: number | null; ttl: number | null }> {
  let ping: { ms: number | null; ttl: number | null } = { ms: null, ttl: null };
  const started = Date.now();
  const checks = [
    ...(methods.icmp
      ? [
          {
            label: "ICMP",
            run: async () => {
              const result = await pingHost(ip);
              if (result.ok) ping = { ms: result.ms, ttl: result.ttl };
              return result.ok;
            },
          },
        ]
      : []),
    ...methods.tcp.map((port) => ({ label: `TCP ${port}`, run: () => tcpAlive(ip, port) })),
    ...methods.udp.map((port) => ({ label: `UDP ${port}`, run: () => udpAlive(ip, port) })),
  ];
  const foundBy = await firstYes(checks);
  return {
    foundBy,
    ms: foundBy === "ICMP" ? ping.ms : foundBy ? Date.now() - started : null,
    ttl: ping.ttl,
  };
}
