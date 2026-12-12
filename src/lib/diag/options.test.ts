import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePingOutput } from "./parse.ts";
import { pingArgs, traceArgs } from "./run.server.ts";

test("ping options: packet size and don't fragment, per system", () => {
  assert.deepEqual(
    pingArgs("10.0.0.1", {}, "linux"),
    ["-c", "1", "-W", "2", "10.0.0.1"],
    "no options: as before",
  );
  assert.deepEqual(pingArgs("10.0.0.1", { size: 1472, dontFragment: true }, "linux"), [
    "-c",
    "1",
    "-W",
    "2",
    "-s",
    "1472",
    "-M",
    "do",
    "10.0.0.1",
  ]);
  assert.deepEqual(pingArgs("10.0.0.1", { size: 1472, dontFragment: true }, "win32"), [
    "-n",
    "1",
    "-w",
    "2000",
    "-l",
    "1472",
    "-f",
    "10.0.0.1",
  ]);
  assert.deepEqual(pingArgs("10.0.0.1", { size: 1472, dontFragment: true }, "darwin"), [
    "-c",
    "1",
    "-W",
    "2000",
    "-s",
    "1472",
    "-D",
    "10.0.0.1",
  ]);
});

test("a packet too big to send without fragmenting says so, with the MTU when known", () => {
  assert.equal(
    parsePingOutput("ping: local error: message too long, mtu=1500").note,
    "Too big without fragmenting (MTU 1500)",
  );
  assert.equal(
    parsePingOutput("From 10.0.0.1 icmp_seq=1 Frag needed and DF set (mtu = 1400)").ok,
    false,
  );
  assert.equal(
    parsePingOutput("Packet needs to be fragmented but DF set.").note,
    "Too big without fragmenting",
  );
});

test("traceroute options: most hops and protocol, per system", () => {
  assert.deepEqual(
    traceArgs("example.com", {}, "linux"),
    ["-n", "-m", "30", "-w", "1", "-q", "2", "example.com"],
    "no options: as before",
  );
  assert.deepEqual(traceArgs("example.com", { maxHops: 15, protocol: "icmp" }, "linux"), [
    "-n",
    "-m",
    "15",
    "-w",
    "1",
    "-q",
    "2",
    "-I",
    "example.com",
  ]);
  assert.deepEqual(traceArgs("example.com", { protocol: "tcp", port: 443 }, "linux"), [
    "-n",
    "-m",
    "30",
    "-w",
    "1",
    "-q",
    "2",
    "-T",
    "-p",
    "443",
    "example.com",
  ]);
  assert.deepEqual(
    traceArgs("example.com", { maxHops: 99, protocol: "tcp" }, "win32"),
    ["-d", "-h", "64", "-w", "1000", "example.com"],
    "tracert: ICMP only, hops capped",
  );
});
