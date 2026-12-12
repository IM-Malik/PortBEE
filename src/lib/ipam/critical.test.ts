import assert from "node:assert/strict";
import test from "node:test";
import {
  cleanCriticalCheck,
  CRITICAL_REMIND_MS,
  DEFAULT_CRITICAL_CHECK,
  describeCriticalCheck,
  durationWords,
  NEW_STATE,
  stepCritical,
  type CriticalState,
} from "./critical.ts";
import { alertLine, applyToHosts, criticalTargets } from "./critical.server.ts";
import { chatBody } from "../renewals/alerts.server.ts";
import type { IpamNet } from "./types.ts";

const check = { ...DEFAULT_CRITICAL_CHECK, failures: 3 };
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 11, 6, 0) + minutes * 60_000);

/** Runs checks in order, returning the events. `sent` marks alerts as delivered. */
function run(results: boolean[], sent = true, start: CriticalState = NEW_STATE) {
  let state = start;
  const events: (string | null)[] = [];
  results.forEach((ok, minute) => {
    const step = stepCritical(state, ok, at(minute), check);
    state = step.state;
    if (sent && (step.event === "down" || step.event === "reminder"))
      state = { ...state, lastAlertAt: at(minute).toISOString() };
    events.push(step.event);
  });
  return { state, events };
}

test("settings: cleaned, at least 1 minute, defaults for nonsense", () => {
  assert.deepEqual(cleanCriticalCheck(null), DEFAULT_CRITICAL_CHECK);
  assert.deepEqual(
    cleanCriticalCheck({ method: "udp", port: 0, everyMinutes: 0, failures: 99 }),
    DEFAULT_CRITICAL_CHECK,
  );
  assert.deepEqual(cleanCriticalCheck({ method: "tcp", port: 22, everyMinutes: 5, failures: 2 }), {
    method: "tcp",
    port: 22,
    everyMinutes: 5,
    failures: 2,
  });
  assert.equal(
    describeCriticalCheck({ method: "tcp", port: 443, everyMinutes: 1, failures: 1 }),
    "TCP 443 every 1 min, down after 1 failed check",
  );
});

test("down only after the set number of failed checks in a row", () => {
  assert.deepEqual(run([false, false, true, false, false]).events, [null, null, null, null, null]);
  const { state, events } = run([true, false, false, false, false]);
  assert.deepEqual(events, [null, null, null, "down", null]);
  assert.equal(state.down, true);
  // Down since the first failed check of the run.
  assert.equal(state.downSince, at(1).toISOString());
});

test("an unsent down alert is asked for again on the next check", () => {
  const { events } = run([false, false, false, false], false);
  assert.deepEqual(events, [null, null, "down", "down"]);
});

test("a reminder every 24 hours while it stays down", () => {
  const { state } = run([false, false, false]);
  const later = new Date(Date.parse(state.lastAlertAt!) + CRITICAL_REMIND_MS - 60_000);
  assert.equal(stepCritical(state, false, later, check).event, null);
  const day = new Date(Date.parse(state.lastAlertAt!) + CRITICAL_REMIND_MS);
  assert.equal(stepCritical(state, false, day, check).event, "reminder");
});

test("back up: an alert only when the down alert went out", () => {
  assert.deepEqual(run([false, false, false, true]).events, [null, null, "down", "up"]);
  assert.deepEqual(run([false, false, false, true], false).events, [null, null, "down", null]);
  const { state } = run([false, false, false, true]);
  assert.equal(state.down, false);
  assert.equal(state.failures, 0);
  assert.equal(state.lastAlertAt, null);
});

test("durations in words", () => {
  assert.equal(durationWords(25 * 60_000), "25 min");
  assert.equal(durationWords(190 * 60_000), "3 h 10 min");
  assert.equal(durationWords(52 * 3_600_000), "2 days 4 h");
});

const net = (id: string, addresses: IpamNet["addresses"]): IpamNet => ({
  id,
  cidr: `10.0.${id}.0/24`,
  name: `Net ${id}`,
  vlan: "",
  parentId: null,
  scannedAt: null,
  hosts: [{ ip: `10.0.${id}.1`, status: "up", hostname: "fw1.example", mac: null, seenAt: "" }],
  addresses,
});

test("targets: critical addresses once each, labelled by note or hostname", () => {
  const targets = criticalTargets([
    net("1", {
      "10.0.1.1": { note: "", reserved: false, critical: true },
      "10.0.1.2": { note: "Core firewall", reserved: true, critical: true },
      "10.0.1.3": { note: "Printer", reserved: false },
    }),
    net("2", { "10.0.1.2": { note: "again", reserved: false, critical: true } }),
  ]);
  assert.deepEqual(
    targets.map((target) => [target.ip, target.label, target.netId]),
    [
      ["10.0.1.1", "fw1.example", "1"],
      ["10.0.1.2", "Core firewall", "1"],
    ],
  );
});

test("alert lines and Slack / Teams bodies", () => {
  const [target] = criticalTargets([
    net("1", { "10.0.1.1": { note: "Core firewall", reserved: false, critical: true } }),
  ]);
  const { state } = run([false, false, false]);
  const down = alertLine("down", target, NEW_STATE, state, check, at(2));
  assert.match(down, /^\*DOWN\* · 10\.0\.1\.1 \(Core firewall\) · network 10\.0\.1\.0\/24 Net 1/);
  assert.match(down, /no answer to ICMP since .*\(3 failed checks in a row\)$/);
  const up = alertLine("up", target, state, NEW_STATE, check, at(40));
  assert.match(up, /^\*BACK UP\* .* after 40 min down$/);

  const slack = chatBody("slack", "PortBee: x is down", [{ text: down, tone: "bad" }], "foot") as {
    text: string;
  };
  assert.match(slack.text, /^\*PortBee: x is down\*\n• \*DOWN\*/);
  const teams = JSON.stringify(chatBody("teams", "T", [{ text: up, tone: "good" }], ""));
  assert.match(teams, /\*\*BACK UP\*\*/);
  assert.match(teams, /"color":"Good"/);
});

test("rows in IPAM follow the checks: up when it answers, down only once it counts as down", () => {
  const nets = [net("1", { "10.0.1.1": { note: "", reserved: false, critical: true } })];
  const tcp = { ...check, method: "tcp" as const, port: 443 };
  // Up already and seen just now: nothing to save.
  const fresh = [{ ...nets[0], hosts: [{ ...nets[0].hosts[0], lastUpAt: at(0).toISOString() }] }];
  assert.equal(
    applyToHosts(fresh, [{ netId: "1", ip: "10.0.1.1", ok: true, down: false }], tcp, at(1)),
    null,
  );
  // A failed check that doesn't yet count as down changes nothing.
  assert.equal(
    applyToHosts(nets, [{ netId: "1", ip: "10.0.1.1", ok: false, down: false }], tcp, at(1)),
    null,
  );
  const down = applyToHosts(
    nets,
    [{ netId: "1", ip: "10.0.1.1", ok: false, down: true }],
    tcp,
    at(2),
  )!;
  assert.equal(down[0].hosts[0].status, "down");
  assert.equal(down[0].hosts[0].hostname, "fw1.example");
  const up = applyToHosts(
    down,
    [{ netId: "1", ip: "10.0.1.1", ok: true, down: false }],
    tcp,
    at(3),
  )!;
  assert.equal(up[0].hosts[0].status, "up");
  assert.equal(up[0].hosts[0].foundBy, "TCP 443");
  // An address never seen before gets a row.
  const added = applyToHosts(
    nets,
    [{ netId: "1", ip: "10.0.1.9", ok: true, down: false }],
    check,
    at(3),
  )!;
  assert.deepEqual(
    added[0].hosts.map((host) => [host.ip, host.status]),
    [
      ["10.0.1.1", "up"],
      ["10.0.1.9", "up"],
    ],
  );
});
