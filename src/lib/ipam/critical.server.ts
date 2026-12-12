import net from "node:net";
import path from "node:path";
import { FEATURES, withinLimit } from "../edition.ts";
import { formatDateTime } from "../dates.ts";
import { readJsonFile, withFileLock, writeJsonFile } from "../files/json-file.server.ts";
import { currentLimits, hasFeature } from "../license/store.server.ts";
import { pingHost } from "../probe/ping.server.ts";
import {
  describeCheckMethod,
  durationWords,
  NEW_STATE,
  stepCritical,
  type CriticalCheck,
  type CriticalDevice,
  type CriticalEvent,
  type CriticalState,
} from "./critical.ts";
import { loadCriticalCheck } from "./settings.server.ts";
import { loadNets, updateNets } from "./store.server.ts";
import type { IpamHost, IpamNet } from "./types.ts";

/**
 * The critical devices checker (Pro and Enterprise, see ./critical.ts). A timer looks every 15
 * seconds whether the next round of checks is due; a round checks every critical device at once
 * and sends one message per kind of change (down, still down, back up).
 *
 *   data/ipam-critical.json   { "devices": { "<ip>": CriticalState } }
 *
 * The state is kept across restarts, so a device that was down is not announced again, and its
 * "back up" alert still goes out.
 */
const file = () => path.join(process.cwd(), "data", "ipam-critical.json");
const TICK_MS = 15_000;
const TCP_WAIT_MS = 3000;
const PARALLEL = 32;

type Stored = { devices: Record<string, CriticalState> };

async function readState(): Promise<Stored> {
  const parsed = await readJsonFile<Partial<Stored> | null>(file(), () => null);
  return { devices: parsed?.devices && typeof parsed.devices === "object" ? parsed.devices : {} };
}

/** A critical address, with what the alert says about it. */
export type Target = { ip: string; netId: string; cidr: string; netName: string; label: string };

/** Every critical address in networks within the license limit, once each. Exported for tests. */
export function criticalTargets(nets: IpamNet[]): Target[] {
  const seen = new Set<string>();
  const out: Target[] = [];
  for (const row of nets) {
    for (const [ip, entry] of Object.entries(row.addresses ?? {})) {
      if (!entry?.critical || seen.has(ip)) continue;
      seen.add(ip);
      const hostname = row.hosts.find((host) => host.ip === ip)?.hostname ?? "";
      out.push({
        ip,
        netId: row.id,
        cidr: row.cidr,
        netName: row.name,
        label: entry.note || hostname || "",
      });
    }
  }
  return out;
}

export async function loadTargets(): Promise<Target[]> {
  const limits = await currentLimits();
  return criticalTargets(withinLimit(await loadNets(), limits.subnets));
}

/** True only when the port accepts the connection: a refusal means the service is not there. */
function tcpOpen(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let done = false;
    const finish = (open: boolean) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(TCP_WAIT_MS, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

async function answers(ip: string, check: CriticalCheck): Promise<boolean> {
  try {
    return check.method === "tcp" ? await tcpOpen(ip, check.port) : (await pingHost(ip)).ok;
  } catch {
    return false;
  }
}

/** Runs `work` on every item, `PARALLEL` at a time. */
async function eachLimited<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await work(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, lane));
  return out;
}

function nameOf(target: Target): string {
  return target.label ? `${target.ip} (${target.label})` : target.ip;
}

function where(target: Target): string {
  return `network ${target.cidr}${target.netName ? ` ${target.netName}` : ""}`;
}

/** The text of each alert line. Exported for tests. */
export function alertLine(
  event: Exclude<CriticalEvent, null>,
  target: Target,
  before: CriticalState,
  after: CriticalState,
  check: CriticalCheck,
  now: Date,
): string {
  const how = describeCheckMethod(check);
  if (event === "up") {
    const since = before.downSince ? Date.parse(before.downSince) : now.getTime();
    return `*BACK UP* · ${nameOf(target)} · ${where(target)} · answered ${how} again at ${formatDateTime(now)}, after ${durationWords(now.getTime() - since)} down`;
  }
  const since = after.downSince ?? now.toISOString();
  if (event === "reminder") {
    return `*STILL DOWN* · ${nameOf(target)} · ${where(target)} · no answer to ${how} since ${formatDateTime(since)} (${durationWords(now.getTime() - Date.parse(since))})`;
  }
  return `*DOWN* · ${nameOf(target)} · ${where(target)} · no answer to ${how} since ${formatDateTime(since)} (${after.failures} failed check${after.failures === 1 ? "" : "s"} in a row)`;
}

const FOOTER =
  "From IPAM → critical devices. While a device stays down, a reminder goes out every 24 hours. Untick Critical on the address to stop its alerts.";

function titleFor(event: Exclude<CriticalEvent, null>, targets: Target[]): string {
  if (targets.length === 1) {
    const name = nameOf(targets[0]);
    return event === "up"
      ? `PortBee: ${name} is back up`
      : event === "reminder"
        ? `PortBee: ${name} is still down`
        : `PortBee: ${name} is down`;
  }
  const n = targets.length;
  return event === "up"
    ? `PortBee: ${n} critical devices are back up`
    : event === "reminder"
      ? `PortBee: ${n} critical devices are still down`
      : `PortBee: ${n} critical devices are down`;
}

/** An address that stays up has its "last seen" refreshed in IPAM at most this often. */
const SEEN_REFRESH_MS = 10 * 60_000;

/** One critical address's result in a round: did it answer, and is it counted as down. */
export type RoundResult = { netId: string; ip: string; ok: boolean; down: boolean };

/**
 * The networks with each critical address's row brought up to date from its check, so IPAM shows
 * it up or down without a scan of the whole network. Up when it answered; down only once it
 * counts as down (a failed check or two in a row changes nothing). null: nothing to save.
 * Exported for tests.
 */
export function applyToHosts(
  nets: IpamNet[],
  results: RoundResult[],
  check: CriticalCheck,
  now: Date,
): IpamNet[] | null {
  const at = now.toISOString();
  let changed = false;
  const byNet = new Map<string, RoundResult[]>();
  for (const result of results) {
    byNet.set(result.netId, [...(byNet.get(result.netId) ?? []), result]);
  }
  const next = nets.map((row) => {
    const mine = byNet.get(row.id);
    if (!mine) return row;
    let hosts = row.hosts;
    for (const result of mine) {
      const index = hosts.findIndex((host) => host.ip === result.ip);
      const host = index >= 0 ? hosts[index] : undefined;
      let updated: IpamHost | null = null;
      if (result.ok) {
        const lastUp = host?.lastUpAt ? Date.parse(host.lastUpAt) : 0;
        if (!host || host.status !== "up" || now.getTime() - lastUp >= SEEN_REFRESH_MS) {
          updated = {
            ip: result.ip,
            hostname: host?.hostname ?? null,
            mac: host?.mac ?? null,
            status: "up",
            seenAt: at,
            lastUpAt: at,
            foundBy: describeCheckMethod(check),
          };
        }
      } else if (result.down && host?.status !== "down") {
        updated = {
          ip: result.ip,
          hostname: host?.hostname ?? null,
          mac: host?.mac ?? null,
          status: "down",
          seenAt: at,
          lastUpAt: host?.lastUpAt ?? (host?.status === "up" ? host.seenAt : null),
          foundBy: host?.foundBy ?? null,
        };
      }
      if (!updated) continue;
      changed = true;
      hosts =
        index >= 0 ? hosts.map((item, i) => (i === index ? updated : item)) : [...hosts, updated];
    }
    return hosts === row.hosts ? row : { ...row, hosts };
  });
  return changed ? next : null;
}

let lastRound = 0;
let busy = false;

/** Checks every critical device once and sends the alerts that calls for. */
export async function runRound(now = new Date()): Promise<void> {
  const check = await loadCriticalCheck();
  const targets = await loadTargets();
  const results = await eachLimited(targets, (target) => answers(target.ip, check));
  // Checks take a few seconds; the state is read and written after them, under the lock.
  const at = new Date(Math.max(now.getTime(), Date.now()));
  const pending: Record<Exclude<CriticalEvent, null>, { target: Target; text: string }[]> = {
    down: [],
    reminder: [],
    up: [],
  };
  const rows: RoundResult[] = [];
  await withFileLock(file(), async () => {
    const before = await readState();
    const devices: Stored["devices"] = {};
    targets.forEach((target, index) => {
      const was = before.devices[target.ip] ?? NEW_STATE;
      const { state, event } = stepCritical(was, results[index], at, check);
      devices[target.ip] = state;
      rows.push({ netId: target.netId, ip: target.ip, ok: results[index], down: state.down });
      if (event)
        pending[event].push({ target, text: alertLine(event, target, was, state, check, at) });
    });
    // Addresses no longer critical are dropped: their alerts stop.
    await writeJsonFile(file(), { devices }, { mode: 0o644 });
  });
  // The addresses' rows in IPAM follow the checks too.
  if (rows.length) await updateNets((nets) => applyToHosts(nets, rows, check, at));

  const { sendChatAlert } = await import("../renewals/alerts.server.ts");
  const sentAt: string[] = [];
  for (const event of ["down", "reminder", "up"] as const) {
    const items = pending[event];
    if (!items.length) continue;
    const sent = await sendChatAlert(
      titleFor(
        event,
        items.map((item) => item.target),
      ),
      items.map((item) => ({ text: item.text, tone: event === "up" ? "good" : "bad" })),
      FOOTER,
      at,
    );
    if (sent && event !== "up") sentAt.push(...items.map((item) => item.target.ip));
    if (sent) console.log(`[ipam] critical devices: sent a "${event}" alert for ${items.length}`);
  }
  // Down alerts and reminders count as sent only once they went out; until then every round
  // tries again (for example once a webhook is saved).
  if (sentAt.length) {
    await withFileLock(file(), async () => {
      const current = await readState();
      for (const ip of sentAt) {
        if (current.devices[ip]?.down) current.devices[ip].lastAlertAt = at.toISOString();
      }
      await writeJsonFile(file(), current, { mode: 0o644 });
    });
  }
}

export async function tick(now = new Date()): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    // Without Advanced settings in the license nothing is checked. The state is kept, so a
    // device that was down is not announced twice once a license is back.
    if (!(await hasFeature(FEATURES.advanced, now))) return;
    const check = await loadCriticalCheck();
    if (now.getTime() - lastRound < check.everyMinutes * 60_000 - TICK_MS / 2) return;
    lastRound = now.getTime();
    await runRound(now);
  } catch (err) {
    console.error("[ipam] critical device checks failed:", err);
  } finally {
    busy = false;
  }
}

export function ensureCriticalChecker() {
  const shared = globalThis as { __portbeeCritical?: boolean };
  if (shared.__portbeeCritical) return;
  shared.__portbeeCritical = true;
  console.log("[ipam] critical device checks started");
  setInterval(() => void tick(), TICK_MS).unref?.();
}

/** The critical devices and their state, for the IPAM page. */
export async function criticalDevices(): Promise<CriticalDevice[]> {
  const [targets, stored] = await Promise.all([loadTargets(), readState()]);
  return targets.map((target) => {
    const state = stored.devices[target.ip] ?? NEW_STATE;
    return {
      ...target,
      status: state.down
        ? "down"
        : state.failures > 0
          ? "failing"
          : state.lastCheckAt
            ? "up"
            : "waiting",
      failures: state.failures,
      downSince: state.downSince,
      lastCheckAt: state.lastCheckAt,
      lastOkAt: state.lastOkAt,
    };
  });
}
