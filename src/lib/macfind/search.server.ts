import { Client } from "ssh2";
import { throwIfAborted } from "../abort.server";
import { connectSwitch } from "../ssh/options";
import { NO_LOGIN } from "../devices/logins.server.ts";
import { formatMacLine } from "../mac/format";
import {
  CONFIG_COMMAND,
  configReadProblem,
  mergeConfigured,
  parseConfiguredMacs,
  type ConfiguredMac,
} from "./config-macs";
import { activeSwitches } from "../switches/store.server";
import { parseSwitchLine, type DeviceLine } from "../switches/parse";
import { supports } from "../vendors/catalog";

import { SWITCHES_AT_ONCE, type MacHit, type SwitchSearch } from "./types";

const MAX_AT_ONCE = 20;

const ACCESS = /^(gi|gigabitethernet|fa|fastethernet|eth|ethernet|tw|twogigabitethernet)\d/i;
const UPLINK =
  /^(twe|twentyfivegigabitethernet|te|tengigabitethernet|hu|hundredgigabitethernet|fo|fortygigabitethernet|po|port-channel|vl|vlan|cpu)/i;

/**
 * `loginOf` says who signs in to each switch (its device login, or one typed for this run). A
 * switch with none is listed with an error and the others are still searched.
 */
export async function searchMac(
  input: string,
  loginOf: (ip: string) => { username: string; password: string } | null,
  only?: string[],
  signal?: AbortSignal,
  atOnce = SWITCHES_AT_ONCE,
): Promise<{ switches: SwitchSearch[] }> {
  const ciscos = uniqueMacs(input);
  if (ciscos.length === 0) throw new Error("Enter at least one MAC address.");
  const lines = only && only.length > 0 ? only : await activeSwitches();
  if (lines.length === 0) throw new Error("Add at least one switch IP.");

  const targets = lines
    .map(parseSwitchLine)
    .filter((row): row is DeviceLine => row !== null && supports(row.vendor, "macLookup"));
  if (targets.length === 0) throw new Error("Select at least one switch that MAC Lookup supports.");

  const foundOnAccess = new Set<string>();
  const switches: SwitchSearch[] = [];
  // Switches are asked `atOnce` at a time, in list order. Before each group, MACs already found on
  // an access port are dropped, and once every MAC is found no more switches are asked.
  const size = Math.min(MAX_AT_ONCE, Math.max(1, Math.round(atOnce)));
  for (let start = 0; start < targets.length; start += size) {
    // Cancel was pressed: do not open any more connections.
    if (signal?.aborted) break;
    const pending = ciscos.filter((mac) => !foundOnAccess.has(mac));
    if (pending.length === 0) break;
    const group = targets.slice(start, start + size);
    const results = await Promise.all(
      group.map((target) => {
        const login = loginOf(target.ip);
        return searchSwitch(
          target.ip,
          target.name,
          login?.username ?? "",
          login?.password ?? "",
          pending,
          signal,
        );
      }),
    );
    for (const result of results) {
      switches.push(result);
      for (const hit of result.hits) {
        // Only a MAC seen in the address table is "found". One that is only written in a port's
        // config may be somewhere else now, so the remaining switches are still searched for it.
        if (hit.kind === "access" && hit.source !== "config") foundOnAccess.add(hit.mac);
      }
    }
  }
  return { switches };
}

function uniqueMacs(input: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of input.split(/[\s,;]+/)) {
    const cisco = formatMacLine(line, "cisco", false);
    const hex = cisco.replace(/\./g, "");
    if (hex.length !== 12 || seen.has(cisco)) continue;
    seen.add(cisco);
    out.push(cisco);
    if (out.length >= 40) break;
  }
  return out;
}

async function searchSwitch(
  switchIp: string,
  configuredName: string,
  username: string,
  password: string,
  ciscos: string[],
  signal?: AbortSignal,
): Promise<SwitchSearch> {
  try {
    if (!username || !password) throw new Error(NO_LOGIN);
    const show = (prefix: string) => [
      ...ciscos.map((cisco) => `${prefix} ${cisco}`),
      ...(configuredName ? [] : ["show running-config | include ^hostname"]),
      // Port security writes MACs into the interface config. That shows where a device belongs
      // even when it is switched off and has aged out of the address table.
      CONFIG_COMMAND,
    ];
    // Everything is asked in ONE session. Cisco IOS allows a single shell per SSH connection and
    // closes the connection when it ends, so a second session on the same connection fails.
    let text = await runCommands(
      switchIp,
      username,
      password,
      show("show mac address-table address"),
      signal,
    );
    if (
      /invalid input|incomplete command/i.test(text) &&
      parseHits(text, switchIp, switchIp).length === 0
    ) {
      text = await runCommands(
        switchIp,
        username,
        password,
        show("show mac-address-table address"),
        signal,
      );
    }
    const tableHits = parseHits(text, switchIp, switchIp);
    const configured: ConfiguredMac[] = parseConfiguredMacs(text).filter((row) =>
      ciscos.includes(row.mac),
    );
    const configNote = configured.length === 0 ? configReadProblem(text) : null;
    const hits = mergeConfigured(tableHits, configured, switchIp, switchIp, (port) =>
      UPLINK.test(port),
    );
    let switchName = configuredName || switchIp;
    if (!configuredName) {
      const match = text.match(/hostname\s+(\S+)/i);
      if (match) switchName = match[1];
    }
    return {
      switchIp,
      switchName,
      ok: true,
      error: null,
      configNote,
      hits: hits.map((hit) => ({ ...hit, switchName })),
    };
  } catch (error) {
    return {
      switchIp,
      switchName: switchIp,
      ok: false,
      error: error instanceof Error ? error.message : "SSH failed",
      hits: [],
    };
  }
}

function parseHits(text: string, switchIp: string, switchName: string): MacHit[] {
  const hits: MacHit[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(\d+)\s+([0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4})\s+\S+\s+(\S+)/i);
    if (!match) continue;
    const port = match[3];
    if (/^dynamic$/i.test(port)) continue;
    const kind = ACCESS.test(port) ? "access" : UPLINK.test(port) ? "uplink" : null;
    if (!kind) continue;
    const key = `${match[2]}:${port}:${match[1]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push({ mac: match[2].toLowerCase(), switchIp, switchName, port, vlan: match[1], kind });
  }
  return hits;
}

/** Connects, runs the commands in one shell, and always closes the connection. */
async function runCommands(
  host: string,
  username: string,
  password: string,
  commands: string[],
  signal?: AbortSignal,
): Promise<string> {
  throwIfAborted(signal);
  const conn = await connectSwitch(host, username, password, 8000);
  // Cancel closes the connection right away, which ends the shell and the wait below.
  const onAbort = () => conn.end();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    throwIfAborted(signal);
    return await runOn(conn, commands);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    conn.end();
  }
}

function runOn(conn: Client, commands: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(
      () => {
        conn.end();
        reject(new Error("Timed out."));
      },
      15000 + commands.length * 8000,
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
        resolve(out);
      });
      stream.write("terminal length 0\n");
      for (const command of commands) stream.write(`${command}\n`);
      stream.write("exit\n");
    });
  });
}
