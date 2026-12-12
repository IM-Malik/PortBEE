import assert from "node:assert/strict";
import dgram from "node:dgram";
import net from "node:net";
import { test } from "node:test";
import {
  cleanMethods,
  DEFAULT_METHODS,
  describeMethods,
  durationText,
  estimateMs,
  MAX_PORTS,
} from "./methods.ts";
import { checkAddress, tcpAlive, udpAlive, udpPayload } from "./probe.server.ts";

/** A port nothing listens on (bound briefly, then freed). */
async function freePort(kind: "tcp" | "udp"): Promise<number> {
  if (kind === "tcp") {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    return port;
  }
  const socket = dgram.createSocket("udp4");
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", resolve));
  const port = socket.address().port;
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  return port;
}

test("methods: ping only by default; saved values are cleaned; at least one way to check", () => {
  assert.deepEqual(cleanMethods(undefined), DEFAULT_METHODS);
  assert.deepEqual(
    cleanMethods({ icmp: false, tcp: [443, "443", 99999, 22], udp: [], arp: false }),
    { icmp: false, tcp: [22, 443], udp: [], arp: false },
  );
  assert.deepEqual(
    cleanMethods({ icmp: false, tcp: [], udp: [], arp: false }).icmp,
    true,
    "nothing chosen falls back to ping",
  );
  assert.equal(
    cleanMethods({ tcp: Array.from({ length: 30 }, (_, i) => i + 1) }).tcp.length,
    MAX_PORTS,
  );
  assert.equal(
    describeMethods({ icmp: true, tcp: [443], udp: [53], arp: true }),
    "ICMP + TCP 443 + UDP 53 + ARP",
  );
});

test("estimate: checks on one address run together, 32 addresses at a time; ARP adds the switch read", () => {
  const ping = estimateMs(254, DEFAULT_METHODS);
  assert.equal(ping, 8 * 1000, "a /24: 8 rounds of 1 s");
  assert.equal(estimateMs(254, { icmp: false, tcp: [443], udp: [], arp: false }), 8 * 800);
  assert.equal(
    estimateMs(254, { icmp: true, tcp: [443, 22], udp: [53], arp: false }),
    8 * 1200,
    "the slowest check sets the pace",
  );
  assert.ok(estimateMs(254, { ...DEFAULT_METHODS, arp: true }) > ping);
  assert.equal(durationText(8000), "about 8 s");
  assert.equal(durationText(4 * 60_000), "about 4 min");
});

test("TCP: only a listening port means the host is there; a refused one doesn't", async () => {
  const server = net.createServer((socket) => socket.end());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const open = (server.address() as net.AddressInfo).port;
  assert.equal(await tcpAlive("127.0.0.1", open), true);
  assert.equal(
    await tcpAlive("127.0.0.1", await freePort("tcp")),
    false,
    "refused: firewalls send it for empty addresses too",
  );
  server.close();
});

test("UDP: a reply, or 'port unreachable', means the host is there; silence doesn't", async () => {
  const server = dgram.createSocket("udp4");
  server.on("message", (_msg, from) => server.send("ok", from.port, from.address));
  await new Promise<void>((resolve) => server.bind(0, "127.0.0.1", resolve));
  assert.equal(await udpAlive("127.0.0.1", server.address().port), true);
  assert.equal(
    await udpAlive("127.0.0.1", await freePort("udp")),
    true,
    "port unreachable = the host answered",
  );
  const silent = dgram.createSocket("udp4");
  await new Promise<void>((resolve) => silent.bind(0, "127.0.0.1", resolve));
  assert.equal(await udpAlive("127.0.0.1", silent.address().port, 300), false);
  server.close();
  silent.close();
  assert.equal(udpPayload(161).length, 40, "SNMP GetRequest");
  assert.equal(udpPayload(137).length, 50, "NetBIOS node status");
});

test("an address is found by the first method that answers, and not found when none does", async () => {
  const server = net.createServer((socket) => socket.end());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  const found = await checkAddress("127.0.0.1", { icmp: false, tcp: [port], udp: [], arp: false });
  assert.equal(found.foundBy, `TCP ${port}`);
  server.close();
  // Nothing answers: a UDP port that stays silent.
  const silent = dgram.createSocket("udp4");
  await new Promise<void>((resolve) => silent.bind(0, "127.0.0.1", resolve));
  const none = await checkAddress("127.0.0.1", {
    icmp: false,
    tcp: [],
    udp: [silent.address().port],
    arp: false,
  });
  assert.equal(none.foundBy, null);
  silent.close();
});
