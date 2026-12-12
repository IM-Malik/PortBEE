import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parsePingOutput, parseTraceLine } from "./parse.ts";

const LINUX_OK = `PING 1.1.1.1 (1.1.1.1) 56(84) bytes of data.
64 bytes from 1.1.1.1: icmp_seq=1 ttl=57 time=12.3 ms

--- 1.1.1.1 ping statistics ---
1 packets transmitted, 1 received, 0% packet loss, time 0ms
rtt min/avg/max/mdev = 12.345/12.345/12.345/0.000 ms
`;
const LINUX_NAMED = `PING one.one.one.one (1.1.1.1) 56(84) bytes of data.
64 bytes from one.one.one.one (1.1.1.1): icmp_seq=1 ttl=57 time=0.412 ms
`;
const LINUX_LOSS = `PING 10.9.9.9 (10.9.9.9) 56(84) bytes of data.

--- 10.9.9.9 ping statistics ---
1 packets transmitted, 0 received, 100% packet loss, time 0ms
`;
const LINUX_UNREACH = `PING 10.9.9.9 (10.9.9.9) 56(84) bytes of data.
From 10.0.0.1 icmp_seq=1 Destination Host Unreachable

--- 10.9.9.9 ping statistics ---
1 packets transmitted, 0 received, +1 errors, 100% packet loss, time 0ms
`;
const MAC_OK = `PING 8.8.8.8 (8.8.8.8): 56 data bytes
64 bytes from 8.8.8.8: icmp_seq=0 ttl=116 time=14.250 ms

--- 8.8.8.8 ping statistics ---
1 packets transmitted, 1 packets received, 0.0% packet loss
round-trip min/avg/max/stddev = 14.250/14.250/14.250/0.000 ms
`;
const WIN_OK = `
Pinging 1.1.1.1 with 32 bytes of data:
Reply from 1.1.1.1: bytes=32 time=12ms TTL=57

Ping statistics for 1.1.1.1:
    Packets: Sent = 1, Received = 1, Lost = 0 (0% loss),
Approximate round trip times in milli-seconds:
    Minimum = 12ms, Maximum = 12ms, Average = 12ms
`;
const WIN_FAST = `Reply from 192.168.1.1: bytes=32 time<1ms TTL=64`;
const WIN_TIMEOUT = `
Pinging 10.9.9.9 with 32 bytes of data:
Request timed out.

Ping statistics for 10.9.9.9:
    Packets: Sent = 1, Received = 0, Lost = 1 (100% loss),
`;
const WIN_UNREACH = `Reply from 192.168.1.5: Destination host unreachable.\r\n\r\nPackets: Sent = 1, Received = 1, Lost = 0 (0% loss)`;
const WIN_TTL = `Reply from 10.0.0.1: TTL expired in transit.`;
const WIN_GERMAN = `Antwort von 1.1.1.1: Bytes=32 Zeit=14ms TTL=57`;

describe("parsePingOutput", () => {
  it("reads a Linux reply", () => {
    assert.deepEqual(parsePingOutput(LINUX_OK), {
      ok: true,
      ms: 12.3,
      ttl: 57,
      from: "1.1.1.1",
      note: null,
    });
  });
  it("reads a Linux reply that shows a name", () => {
    const sample = parsePingOutput(LINUX_NAMED);
    assert.equal(sample.ok, true);
    assert.equal(sample.ms, 0.412);
    assert.equal(sample.from, "1.1.1.1");
  });
  it("reads a macOS reply", () => {
    assert.deepEqual(parsePingOutput(MAC_OK), {
      ok: true,
      ms: 14.25,
      ttl: 116,
      from: "8.8.8.8",
      note: null,
    });
  });
  it("reads Windows replies, including time<1ms", () => {
    assert.deepEqual(parsePingOutput(WIN_OK), {
      ok: true,
      ms: 12,
      ttl: 57,
      from: "1.1.1.1",
      note: null,
    });
    const fast = parsePingOutput(WIN_FAST);
    assert.equal(fast.ok, true);
    assert.ok(fast.ms !== null && fast.ms < 1);
  });
  it("copes with a non-English Windows reply", () => {
    const sample = parsePingOutput(WIN_GERMAN);
    assert.equal(sample.ok, true);
    assert.equal(sample.ms, 14);
    assert.equal(sample.ttl, 57);
  });
  it("treats loss, timeouts and unreachable replies as not ok", () => {
    assert.deepEqual(parsePingOutput(LINUX_LOSS), {
      ok: false,
      ms: null,
      ttl: null,
      from: null,
      note: "No reply",
    });
    assert.equal(parsePingOutput(LINUX_UNREACH).note, "Destination unreachable");
    assert.equal(parsePingOutput(WIN_TIMEOUT).note, "No reply");
    const unreachable = parsePingOutput(WIN_UNREACH);
    assert.equal(unreachable.ok, false);
    assert.equal(unreachable.note, "Destination unreachable");
    assert.equal(unreachable.from, "192.168.1.5");
    const expired = parsePingOutput(WIN_TTL);
    assert.equal(expired.ok, false);
    assert.equal(expired.note, "TTL expired");
  });
  it("does not mistake empty output for success", () => {
    assert.equal(parsePingOutput("").ok, false);
  });
});

describe("parseTraceLine", () => {
  it("reads Linux/macOS lines", () => {
    const hop = parseTraceLine(" 1  192.168.1.1  0.412 ms  0.377 ms");
    assert.deepEqual(hop, {
      hop: 1,
      address: "192.168.1.1",
      times: [0.412, 0.377],
      lost: 0,
      avgMs: (0.412 + 0.377) / 2,
      name: null,
    });
    const mixed = parseTraceLine(" 3  10.0.0.1  1.2 ms  10.0.0.2  1.4 ms *");
    assert.equal(mixed?.address, "10.0.0.1");
    assert.deepEqual(mixed?.times, [1.2, 1.4]);
    assert.equal(mixed?.lost, 1);
  });
  it("reads a hop with no answers", () => {
    const hop = parseTraceLine(" 2  * *");
    assert.deepEqual(hop, { hop: 2, address: null, times: [], lost: 2, avgMs: null, name: null });
  });
  it("reads Windows lines", () => {
    const quick = parseTraceLine("  1    <1 ms    <1 ms    <1 ms  192.168.1.1");
    assert.equal(quick?.address, "192.168.1.1");
    assert.equal(quick?.times.length, 3);
    assert.ok((quick?.avgMs ?? 9) < 1);
    const timeout = parseTraceLine("  2     *        *        *     Request timed out.");
    assert.equal(timeout?.address, null);
    assert.equal(timeout?.lost, 3);
    assert.equal(parseTraceLine("  3    12 ms    11 ms    12 ms  10.0.0.1")?.avgMs, 35 / 3);
  });
  it("prefers the bracketed address when names are shown", () => {
    assert.equal(
      parseTraceLine("  3    12 ms    11 ms    12 ms  gw.example.net [10.0.0.1]")?.address,
      "10.0.0.1",
    );
    assert.equal(
      parseTraceLine(" 4  gw.example.net (10.0.0.9)  1.2 ms  1.1 ms")?.address,
      "10.0.0.9",
    );
  });
  it("ignores headers and footers", () => {
    for (const line of [
      "traceroute to 8.8.8.8 (8.8.8.8), 30 hops max, 60 byte packets",
      "Tracing route to 8.8.8.8 over a maximum of 30 hops",
      "over a maximum of 30 hops:",
      "Trace complete.",
      "",
      "  ",
    ]) {
      assert.equal(parseTraceLine(line), null, JSON.stringify(line));
    }
  });
});
