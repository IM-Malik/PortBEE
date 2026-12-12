import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { withPingSlot } from "../scan/limit.server.ts";

const execFileAsync = promisify(execFile);

export type PingResult = {
  ok: boolean;
  ms: number | null;
  ttl: number | null;
};

export async function pingHost(host: string): Promise<PingResult> {
  // Never an option for ping: a "host" starting with - would be read as one (audit S-28).
  if (!host || host.startsWith("-") || /\s/.test(host)) return { ok: false, ms: null, ttl: null };
  const win = process.platform === "win32";
  // -W is milliseconds on macOS but seconds on Linux.
  const mac = process.platform === "darwin";
  const args = win
    ? ["-n", "1", "-w", "1000", host]
    : mac
      ? ["-c", "1", "-W", "1000", host]
      : ["-c", "1", "-W", "1", host];
  try {
    // Within the server-wide limit on ping processes, shared by every scan.
    const { stdout } = await withPingSlot(() =>
      execFileAsync("ping", args, {
        timeout: 3000,
        windowsHide: true,
        encoding: "utf8",
      }),
    );
    const text = String(stdout);
    if (
      /destination (host|net) unreachable|ttl expired|transmit failed|request timed out|100% loss/i.test(
        text,
      )
    ) {
      return { ok: false, ms: null, ttl: null };
    }
    const ttlMatch = text.match(/\bttl[=:]?\s*(\d+)/i);
    if (!ttlMatch) return { ok: false, ms: null, ttl: null };
    const timeMatch = text.match(/time[=<]?\s*([\d.]+)\s*ms/i);
    return {
      ok: true,
      ms: timeMatch ? Math.round(Number(timeMatch[1])) : null,
      ttl: Number(ttlMatch[1]),
    };
  } catch {
    return { ok: false, ms: null, ttl: null };
  }
}

export async function readArpTable(): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const text = await readFile("/proc/net/arp", "utf8");
    for (const line of text.split("\n").slice(1)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 4) continue;
      const ip = parts[0];
      const flags = parts[2];
      const mac = normalizeMac(parts[3]);
      if (ip && mac && flags !== "0x0") map.set(ip, mac);
    }
  } catch {
    // not Linux, or no /proc
  }
  try {
    const { stdout } = await execFileAsync("arp", ["-a"], {
      timeout: 4000,
      windowsHide: true,
      encoding: "utf8",
    });
    const re = /(\d{1,3}(?:\.\d{1,3}){3})\s+([0-9a-f]{2}(?:[-:][0-9a-f]{2}){5})/gi;
    let match: RegExpExecArray | null;
    while ((match = re.exec(String(stdout)))) {
      const mac = normalizeMac(match[2]);
      if (mac) map.set(match[1], mac);
    }
  } catch {
    // arp not available
  }
  return map;
}

function normalizeMac(raw: string): string | null {
  const hex = raw.toLowerCase().replace(/-/g, ":");
  if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(hex)) return null;
  if (hex === "00:00:00:00:00:00" || hex === "ff:ff:ff:ff:ff:ff") return null;
  return hex;
}
