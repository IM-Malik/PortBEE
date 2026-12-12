import assert from "node:assert/strict";
import test from "node:test";
import { columnsOf, faceplates, placeOf } from "./faceplate.ts";
import type { PortSecurityPort } from "./types.ts";

const port = (name: string): PortSecurityPort => ({
  interface: name,
  member: null,
  status: "connected",
  secured: false,
  description: "",
  vlan: "1",
  maxMacs: 0,
  currentMacs: 0,
  stickyMacs: 0,
  violationMode: "",
  violationCount: 0,
  errDisabled: false,
  errReason: null,
  macs: [],
  kind: "physical",
  mode: null,
  nativeVlan: null,
  allowedVlans: null,
  forwardingVlans: null,
  channelMembers: [],
  channelProtocol: null,
  channelGroup: null,
  addresses: [],
  virtualIps: [],
  lineProtocol: null,
});

test("names: member, module and port", () => {
  assert.deepEqual(placeOf("GigabitEthernet2/0/14"), {
    prefix: "GigabitEthernet",
    member: 2,
    module: 0,
    number: 14,
  });
  assert.deepEqual(placeOf("Te1/1/3"), { prefix: "Te", member: 1, module: 1, number: 3 });
  assert.deepEqual(placeOf("Fa0/7"), { prefix: "Fa", member: null, module: 0, number: 7 });
  assert.equal(placeOf("Port-channel1"), null);
  assert.equal(placeOf("Vlan10"), null);
});

test("a stack: one faceplate per member, uplinks in their own block, odd ports on top", () => {
  const ports = [
    ...Array.from({ length: 24 }, (_, i) => port(`Gi1/0/${i + 1}`)),
    ...Array.from({ length: 4 }, (_, i) => port(`Te1/1/${i + 1}`)),
    ...Array.from({ length: 24 }, (_, i) => port(`Gi2/0/${i + 1}`)),
    port("Po1"),
    port("Ap1/0/1"),
  ];
  const { plates, others } = faceplates(ports, [1, 2]);
  assert.deepEqual(
    plates.map((plate) => plate.member),
    [1, 2],
  );
  assert.deepEqual(
    plates[0].blocks.map((block) => [block.module, block.sfp, block.sockets.length]),
    [
      [0, false, 24],
      [1, true, 4],
    ],
  );
  assert.deepEqual(
    plates[1].blocks.map((block) => block.module),
    [0],
  );
  assert.deepEqual(
    others.map((item) => item.interface),
    ["Po1", "Ap1/0/1"],
  );
  const columns = columnsOf(plates[0].blocks[0]);
  assert.equal(columns.length, 12);
  assert.deepEqual(
    [columns[0][0].number, columns[0][1]?.number, columns[11][0].number, columns[11][1]?.number],
    [1, 2, 23, 24],
  );
});

test("gaps in the numbering are empty sockets; an odd count is rounded up to even", () => {
  const { plates } = faceplates([port("Gi1/0/1"), port("Gi1/0/2"), port("Gi1/0/5")], []);
  const sockets = plates[0].blocks[0].sockets;
  assert.equal(sockets.length, 6);
  assert.deepEqual(
    sockets.map((socket) => socket.port?.interface ?? null),
    ["Gi1/0/1", "Gi1/0/2", null, null, "Gi1/0/5", null],
  );
});

test("a stack member that reported no ports still gets a faceplate; plain names go on the first member", () => {
  const { plates } = faceplates([port("Gi0/1"), port("Gi0/2")], [1, 2]);
  assert.deepEqual(
    plates.map((plate) => [plate.member, plate.blocks.length]),
    [
      [1, 1],
      [2, 0],
    ],
  );
  const single = faceplates([port("Fa0/1"), port("Gi0/1")], []).plates;
  assert.deepEqual(
    single.map((plate) => plate.member),
    [null],
  );
  assert.equal(
    single[0].blocks[0].sockets[0].port?.interface,
    "Fa0/1",
    "the first reported wins a shared number",
  );
});
