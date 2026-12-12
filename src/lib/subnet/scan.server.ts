import net from "node:net";
import { lookupHostname } from "../probe/hostname.server";
import { pingHost, readArpTable } from "../probe/ping.server";
import { switchArp } from "../probe/switch-arp.server";
import type { ScanMethods } from "../scan/methods.ts";
import { checkAddress } from "../scan/probe.server.ts";
import type { SubnetHostResult } from "./types";

const EXTRA_PORTS = [22, 80, 443, 445, 3389];
const TCP_TIMEOUT_MS = 800;

/**
 * Scans addresses. Without `methods` (Community): ping, then TCP 80, 443 and 22 for an address
 * that doesn't answer it. With `methods` (Advanced settings): exactly the methods chosen.
 */
export async function scanIps(
  ips: string[],
  login: ((ip: string) => { username: string; password: string } | null) | null = null,
  methods: ScanMethods | null = null,
): Promise<SubnetHostResult[]> {
  if (methods) return scanWithMethods(ips, login, methods);
  const pinged = await Promise.all(
    ips.map(async (ip) => {
      const ping = await pingHost(ip);
      return { ip, ping };
    }),
  );

  const arp = await readArpTable();
  const remote = await switchArp(login);
  for (const [ip, mac] of remote) {
    if (!arp.has(ip)) arp.set(ip, mac);
  }

  return Promise.all(
    pinged.map(async ({ ip, ping }) => {
      let openPorts: number[] = [];
      let status: SubnetHostResult["status"] = ping.ok ? "up" : "down";
      let latencyMs = ping.ms;
      const ttl = ping.ttl;

      if (ping.ok) {
        openPorts = await openTcpPorts(ip);
      } else {
        const fallback = await firstOpenPort(ip);
        if (fallback !== null) {
          status = "up";
          latencyMs = fallback.ms;
          openPorts = [fallback.port];
        }
      }

      let hostname: string | null = null;
      if (status === "up") {
        hostname = await lookupHostname(ip);
      }

      return {
        ip,
        status,
        hostname,
        mac: arp.get(ip) ?? null,
        latencyMs,
        ttl,
        openPorts,
        error: null,
      };
    }),
  );
}

async function openTcpPorts(ip: string): Promise<number[]> {
  const checks = await Promise.all(
    EXTRA_PORTS.map(async (port) => ({ port, ...(await tcpProbe(ip, port)) })),
  );
  return checks.filter((row) => row.open).map((row) => row.port);
}

async function firstOpenPort(ip: string): Promise<{ port: number; ms: number } | null> {
  for (const port of [80, 443, 22]) {
    const result = await tcpProbe(ip, port);
    if (result.open && result.ms !== null) return { port, ms: result.ms };
  }
  return null;
}

function tcpProbe(host: string, port: number): Promise<{ open: boolean; ms: number | null }> {
  const started = Date.now();
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const finish = (open: boolean) => {
      if (settled) return;
      settled = true;
      const ms = Date.now() - started;
      socket.removeAllListeners();
      socket.destroy();
      resolve({ open, ms: open ? ms : null });
    };
    socket.setTimeout(TCP_TIMEOUT_MS);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

async function scanWithMethods(
  ips: string[],
  login: ((ip: string) => { username: string; password: string } | null) | null,
  methods: ScanMethods,
): Promise<SubnetHostResult[]> {
  const checked = await Promise.all(
    ips.map(async (ip) => ({ ip, ...(await checkAddress(ip, methods)) })),
  );
  const arp = await readArpTable();
  for (const [ip, mac] of await switchArp(login)) {
    if (!arp.has(ip)) arp.set(ip, mac);
  }
  return Promise.all(
    checked.map(async (row) => {
      const foundBy = row.foundBy ?? (methods.arp && arp.has(row.ip) ? "ARP" : null);
      const up = foundBy !== null;
      return {
        ip: row.ip,
        status: up ? "up" : "down",
        hostname: up ? await lookupHostname(row.ip) : null,
        mac: arp.get(row.ip) ?? null,
        latencyMs: row.ms,
        ttl: row.ttl,
        openPorts: up ? await openTcpPorts(row.ip) : [],
        error: null,
        foundBy,
      } satisfies SubnetHostResult;
    }),
  );
}
