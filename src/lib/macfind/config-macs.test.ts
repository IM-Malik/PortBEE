import assert from "node:assert/strict";
import test from "node:test";
import {
  CONFIG_COMMAND,
  configReadProblem,
  mergeConfigured,
  parseConfiguredMacs,
  samePort,
  shortPort,
} from "./config-macs.ts";
import type { MacHit } from "./types.ts";

const sample = `sw1#show running-config | include ^interface|port-security mac-address
interface Vlan1
interface GigabitEthernet1/0/1
 switchport port-security mac-address sticky 0011.2233.4455
 switchport port-security mac-address sticky 0011.2233.4466
interface GigabitEthernet1/0/2
 switchport port-security mac-address sticky
interface GigabitEthernet1/0/3
 switchport port-security mac-address AABB.CCDD.EEFF vlan 20
interface TenGigabitEthernet1/1/1
sw1#`;

test("short names match what the address table prints", () => {
  assert.equal(shortPort("GigabitEthernet1/0/5"), "Gi1/0/5");
  assert.equal(shortPort("TenGigabitEthernet1/1/1"), "Te1/1/1");
  assert.equal(shortPort("FastEthernet0/24"), "Fa0/24");
  assert.equal(shortPort("Port-channel3"), "Po3");
  assert.equal(shortPort("Gi1/0/5"), "Gi1/0/5");
  assert.equal(samePort("GigabitEthernet1/0/5", "gi1/0/5"), true);
});

test("reads sticky and static MACs under the right interface", () => {
  const rows = parseConfiguredMacs(sample);
  assert.deepEqual(rows, [
    { mac: "0011.2233.4455", port: "Gi1/0/1", type: "sticky", vlan: null },
    { mac: "0011.2233.4466", port: "Gi1/0/1", type: "sticky", vlan: null },
    { mac: "aabb.ccdd.eeff", port: "Gi1/0/3", type: "static", vlan: "20" },
  ]);
});

test("a bare 'sticky' line with no address is ignored", () => {
  assert.equal(
    parseConfiguredMacs(
      " interface GigabitEthernet1/0/2\n switchport port-security mac-address sticky\n",
    ).length,
    0,
  );
});

const live: MacHit = {
  mac: "0011.2233.4455",
  switchIp: "10.0.0.1",
  switchName: "sw1",
  port: "Gi1/0/1",
  vlan: "10",
  kind: "access",
};
const notUplink = () => false;

test("same MAC on the same port in table and config is one row marked both", () => {
  const rows = mergeConfigured([live], parseConfiguredMacs(sample), "10.0.0.1", "sw1", notUplink);
  const mine = rows.filter((row) => row.mac === "0011.2233.4455");
  assert.equal(mine.length, 1);
  assert.equal(mine[0].source, "both");
  assert.equal(mine[0].configType, "sticky");
  assert.equal(mine[0].vlan, "10");
});

test("a MAC only in the config becomes a config row", () => {
  const rows = mergeConfigured([], parseConfiguredMacs(sample), "10.0.0.1", "sw1", notUplink);
  const row = rows.find((item) => item.mac === "aabb.ccdd.eeff");
  assert.equal(row?.source, "config");
  assert.equal(row?.port, "Gi1/0/3");
  assert.equal(row?.vlan, "20");
  assert.equal(row?.kind, "access");
});

test("a device that moved shows live on its new port and configured on the old one", () => {
  const moved: MacHit = { ...live, port: "Gi1/0/9" };
  const rows = mergeConfigured([moved], parseConfiguredMacs(sample), "10.0.0.1", "sw1", notUplink);
  const ports = rows
    .filter((row) => row.mac === "0011.2233.4455")
    .map((row) => `${row.port}:${row.source}`);
  assert.deepEqual(ports.sort(), ["Gi1/0/1:config", "Gi1/0/9:table"]);
});

test("a refused config command is reported, a normal reply is not", () => {
  assert.ok(
    configReadProblem(`sw1#${CONFIG_COMMAND}\r\n% Invalid input detected at '^' marker.\r\nsw1#`),
  );
  assert.ok(configReadProblem(`sw1#${CONFIG_COMMAND}\r\nCommand authorization failed.\r\n`));
  assert.equal(
    configReadProblem(
      `sw1#${CONFIG_COMMAND}\r\ninterface Vlan1\r\ninterface GigabitEthernet1/0/1\r\n`,
    ),
    null,
  );
  assert.equal(configReadProblem("no echo of the command here"), null);
});
