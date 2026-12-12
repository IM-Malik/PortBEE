import { createHash } from "node:crypto";
import { appendCapped } from "../files/capped";
import { connectSwitch } from "../ssh/options";
import { activeSwitches } from "../switches/store.server";
import { parseSwitchLine, type DeviceLine } from "../switches/parse";
import { supports } from "../vendors/catalog";

const CACHE_MS = 90_000;
// The first switches in the list are the core gateways. Only these are asked for ARP.
// (Devices whose vendor has no ARP support, such as firewalls, are skipped.)
const CORE_COUNT = 2;

/**
 * Kept for a short while so a chunked scan doesn't log in again. Only for the same switches and the
 * same logins (audit S-21): a scan by someone whose logins reach fewer switches never gets ARP
 * entries read with someone else's login. A lookup that found nothing isn't kept.
 */
let cached: { at: number; key: string; map: Map<string, string> } | null = null;

/** ARP from the configured switches. Cached so a chunked scan does not log in again. */
/** `loginOf`: who signs in to each switch (its device login); switches without one are skipped. */
export async function switchArp(
  loginOf: ((ip: string) => { username: string; password: string } | null) | null,
): Promise<Map<string, string>> {
  if (!loginOf) return new Map();
  const targets = await coreSwitches();
  const asked = targets.flatMap((target) => {
    const login = loginOf(target.ip);
    return login ? [{ target, login }] : [];
  });
  if (!asked.length) return new Map();
  const key = createHash("sha256")
    .update(
      JSON.stringify(asked.map(({ target, login }) => [target.ip, login.username, login.password])),
    )
    .digest("hex");
  if (cached && cached.key === key && Date.now() - cached.at < CACHE_MS) return cached.map;

  const map = new Map<string, string>();
  let failed = false;
  for (const { target, login } of asked) {
    try {
      const text = await runArp(target.ip, login.username, login.password);
      for (const [ip, mac] of parseArp(text)) map.set(ip, mac);
    } catch {
      // One switch failing should not drop the others or the scan.
      failed = true;
    }
  }
  if (map.size && !failed) cached = { at: Date.now(), key, map };
  return map;
}

/** The switches asked for ARP: the first ones on the Devices page whose vendor supports it. */
export async function coreSwitches(): Promise<DeviceLine[]> {
  return (await activeSwitches())
    .map(parseSwitchLine)
    .filter((row): row is DeviceLine => row !== null && supports(row.vendor, "arp"))
    .slice(0, CORE_COUNT);
}

export function parseArp(text: string): Map<string, string> {
  const map = new Map<string, string>();
  const re =
    /Internet\s+(\d{1,3}(?:\.\d{1,3}){3})\s+\S+\s+([0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}|[0-9a-f]{2}(?:[:.-][0-9a-f]{2}){5})/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const mac = toColon(match[2]);
    if (mac) map.set(match[1], mac);
  }
  return map;
}

function toColon(raw: string): string | null {
  const hex = raw.toLowerCase().replace(/[^0-9a-f]/g, "");
  if (hex.length !== 12) return null;
  const mac = hex.match(/.{2}/g)?.join(":") ?? "";
  if (!mac || mac === "00:00:00:00:00:00" || mac === "ff:ff:ff:ff:ff:ff") return null;
  return mac;
}

async function runArp(host: string, username: string, password: string): Promise<string> {
  const conn = await connectSwitch(host, username, password, 12000);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      conn.end();
      reject(new Error("Timed out."));
    }, 12000);
    conn.shell((err, stream) => {
      if (err) {
        clearTimeout(timer);
        conn.end();
        reject(err);
        return;
      }
      let out = "";
      stream.on("data", (chunk: Buffer) => {
        out = appendCapped(out, chunk.toString());
        if (out.endsWith("--More--") || out.endsWith("--More-- ")) stream.write(" ");
      });
      stream.on("close", () => {
        clearTimeout(timer);
        conn.end();
        resolve(out);
      });
      stream.write("terminal length 0\nshow ip arp\nexit\n");
    });
  });
}
