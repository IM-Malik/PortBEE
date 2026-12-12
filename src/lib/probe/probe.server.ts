import dns from "node:dns/promises";
import net from "node:net";
import { isIpAddress, isIPv6, parseHostLine } from "./parse";
import { pingHost } from "./ping.server";
import { DEFAULT_PORTS, type HostAddress, type HostProbeResult, type IpProbe } from "./types";

const CONNECT_TIMEOUT_MS = 2200;

type ProbeTarget = { ip: string; family: IpProbe["family"] };

export async function runProbe(input: string): Promise<HostProbeResult> {
  const parsed = parseHostLine(input);
  const checkedAt = new Date().toISOString();

  if (!parsed) {
    return {
      input,
      hostname: input.trim(),
      ports: [...DEFAULT_PORTS],
      addresses: [],
      cnames: [],
      probes: [],
      status: "unresolved",
      latencyMs: null,
      error: "Not a valid hostname or IP",
      checkedAt,
    };
  }

  const ports = parsed.port ? [parsed.port] : [...DEFAULT_PORTS];
  const hostname = parsed.hostname;

  try {
    const { addresses, cnames } = await resolveAll(hostname);
    if (addresses.length === 0) {
      return {
        input,
        hostname,
        ports,
        addresses,
        cnames,
        probes: [],
        status: "unresolved",
        latencyMs: null,
        error: "No A or AAAA records",
        checkedAt,
      };
    }

    const targets: ProbeTarget[] = [
      ...addresses.map((addr) => ({ ip: addr.ip, family: addr.family })),
      { ip: hostname, family: "host" },
    ];

    const probes: IpProbe[] = await Promise.all(
      targets.map(async (target) => {
        const ping = await pingHost(target.ip);
        if (ping.ok) {
          return {
            ip: target.ip,
            family: target.family,
            ports: ports.map((port) => ({ port, open: true, ms: ping.ms })),
          };
        }
        return {
          ip: target.ip,
          family: target.family,
          ports: await Promise.all(ports.map((port) => tcpProbe(target.ip, port))),
        };
      }),
    );

    const openSamples = probes.flatMap((probe) =>
      probe.ports.filter((p) => p.open && p.ms !== null),
    );
    const status = openSamples.length > 0 ? "up" : "down";
    const latencyMs =
      openSamples.length > 0 ? Math.min(...openSamples.map((p) => p.ms as number)) : null;

    return {
      input,
      hostname,
      ports,
      addresses,
      cnames,
      probes,
      status,
      latencyMs,
      error: null,
      checkedAt,
    };
  } catch (error) {
    return {
      input,
      hostname,
      ports,
      addresses: [],
      cnames: [],
      probes: [],
      status: "unresolved",
      latencyMs: null,
      error: error instanceof Error ? error.message : "Lookup failed",
      checkedAt,
    };
  }
}

async function resolveAll(
  hostname: string,
): Promise<{ addresses: HostAddress[]; cnames: string[] }> {
  if (isIpAddress(hostname)) {
    return {
      addresses: [{ ip: hostname, family: isIPv6(hostname) ? "AAAA" : "A" }],
      cnames: [],
    };
  }

  const [a, aaaa, cnames] = await Promise.all([
    dns.resolve4(hostname).catch(() => [] as string[]),
    dns.resolve6(hostname).catch(() => [] as string[]),
    dns.resolveCname(hostname).catch(() => [] as string[]),
  ]);

  let v4 = unique(a);
  let v6 = unique(aaaa);

  if (v4.length === 0 && v6.length === 0) {
    const looked = await dns
      .lookup(hostname, { all: true })
      .catch(() => [] as { address: string; family: number }[]);
    for (const row of looked) {
      if (row.family === 6) v6.push(row.address);
      else v4.push(row.address);
    }
    v4 = unique(v4);
    v6 = unique(v6);
  }

  const addresses: HostAddress[] = [
    ...v4.map((ip) => ({ ip, family: "A" as const })),
    ...v6.map((ip) => ({ ip, family: "AAAA" as const })),
  ];

  return { addresses, cnames: unique(cnames) };
}

function tcpProbe(
  host: string,
  port: number,
): Promise<{ port: number; open: boolean; ms: number | null }> {
  const started = Date.now();
  return new Promise((resolve) => {
    const socket = net.connect({
      host,
      port,
      ...(isIPv6(host) ? { family: 6 as const } : {}),
    });

    let settled = false;
    const finish = (open: boolean) => {
      if (settled) return;
      settled = true;
      const ms = Date.now() - started;
      socket.removeAllListeners();
      socket.destroy();
      resolve({ port, open, ms: open ? ms : null });
    };

    socket.setTimeout(CONNECT_TIMEOUT_MS);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
