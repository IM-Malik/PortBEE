import type { MacHit } from "./types.ts";

/** One MAC written into an interface's port-security config. */
export type ConfiguredMac = {
  mac: string;
  port: string;
  type: "sticky" | "static";
  vlan: string | null;
};

/** What the switch is asked for: interface names plus every port-security MAC line. */
export const CONFIG_COMMAND = "show running-config | include ^interface|port-security mac-address";

const SHORT: [RegExp, string][] = [
  [/^TwentyFiveGigE/i, "Twe"],
  [/^TwoGigabitEthernet/i, "Tw"],
  [/^TenGigabitEthernet/i, "Te"],
  [/^FortyGigabitEthernet/i, "Fo"],
  [/^HundredGigE/i, "Hu"],
  [/^GigabitEthernet/i, "Gi"],
  [/^FastEthernet/i, "Fa"],
  [/^Port-channel/i, "Po"],
];

/** GigabitEthernet1/0/5 -> Gi1/0/5, the way the address table prints it. */
export function shortPort(name: string): string {
  const value = name.trim();
  for (const [pattern, short] of SHORT) {
    if (pattern.test(value)) return short + value.replace(pattern, "");
  }
  return value;
}

export function samePort(a: string, b: string): boolean {
  return shortPort(a).toLowerCase() === shortPort(b).toLowerCase();
}

const MAC_LINE =
  /port-security\s+mac-address\s+(?:(sticky)\s+)?([0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4})\b(?:.*\bvlan\s+(\d+))?/i;

/** Reads `interface X` lines and the port-security MAC lines under them. */
export function parseConfiguredMacs(text: string): ConfiguredMac[] {
  const out: ConfiguredMac[] = [];
  const seen = new Set<string>();
  let current: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const start = raw.match(/^interface\s+(\S+)/i);
    if (start) {
      current = shortPort(start[1]);
      continue;
    }
    if (!current) continue;
    const line = raw.match(MAC_LINE);
    if (!line) continue;
    const mac = line[2].toLowerCase();
    const key = `${mac}|${current.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ mac, port: current, type: line[1] ? "sticky" : "static", vlan: line[3] ?? null });
  }
  return out;
}

/**
 * If the switch refused the config command (for example the login is not allowed to read the
 * running config), say so, so a missing config match is not mistaken for "not configured".
 */
export function configReadProblem(output: string): string | null {
  const at = output.indexOf(CONFIG_COMMAND);
  if (at === -1) return null;
  const reply = output.slice(at + CONFIG_COMMAND.length);
  if (
    /invalid input|incomplete command|authorization failed|not authorized|permission denied|privilege/i.test(
      reply,
    )
  ) {
    return "The switch would not show the port configuration to this login, so port-security MACs could not be checked. The login may need privilege level 15.";
  }
  return null;
}

/**
 * Combines what the address table shows with what the port config says.
 * Same MAC on the same port in both -> one row marked "both".
 * In the config only (device off, or it moved) -> an extra row marked "config".
 */
export function mergeConfigured(
  tableHits: MacHit[],
  configured: ConfiguredMac[],
  switchIp: string,
  switchName: string,
  isUplink: (port: string) => boolean,
): MacHit[] {
  const merged: MacHit[] = tableHits.map((hit) => ({ ...hit, source: "table" as const }));
  for (const item of configured) {
    const live = merged.find((hit) => hit.mac === item.mac && samePort(hit.port, item.port));
    if (live) {
      live.source = "both";
      live.configType = item.type;
      continue;
    }
    merged.push({
      mac: item.mac,
      switchIp,
      switchName,
      port: item.port,
      vlan: item.vlan ?? "—",
      kind: isUplink(item.port) ? "uplink" : "access",
      source: "config",
      configType: item.type,
    });
  }
  return merged;
}
