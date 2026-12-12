import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { hostsToCsv, networksToCsv, parseNetworkList } from "./csv.ts";
import type { IpamNet } from "./types.ts";

describe("parseNetworkList", () => {
  it("reads a CSV with a header in any column order", () => {
    const rows = parseNetworkList(
      "VLAN,Name,Network\n39,Floor 3,10.33.39.0/23\n40,Guests,10.40.0.0/24\n",
    );
    assert.deepEqual(
      rows.map((r) => [r.cidr, r.name, r.vlan, r.error]),
      [
        ["10.33.38.0/23", "Floor 3", "39", null],
        ["10.40.0.0/24", "Guests", "40", null],
      ],
    );
  });

  it("reads headerless lines: network, name, vlan", () => {
    const rows = parseNetworkList("10.1.0.0/24,Servers,10\n10.2.0.0/24,Printers");
    assert.equal(rows[0].vlan, "10");
    assert.equal(rows[1].name, "Printers");
    assert.equal(rows[1].vlan, "");
  });

  it("reads tab separated text pasted from a spreadsheet", () => {
    const rows = parseNetworkList("10.1.0.0/24\tServers\t10\n10.2.0.0/24\tCameras\t20");
    assert.deepEqual(
      rows.map((r) => [r.cidr, r.name, r.vlan]),
      [
        ["10.1.0.0/24", "Servers", "10"],
        ["10.2.0.0/24", "Cameras", "20"],
      ],
    );
  });

  it("reads space separated lines and finds the VLAN at the end", () => {
    const rows = parseNetworkList(
      "10.1.0.0/24 Front Desk 15\n10.2.0.0/24 Back Office\n10.3.0.0/24",
    );
    assert.deepEqual(
      rows.map((r) => [r.cidr, r.name, r.vlan]),
      [
        ["10.1.0.0/24", "Front Desk", "15"],
        ["10.2.0.0/24", "Back Office", ""],
        ["10.3.0.0/24", "", ""],
      ],
    );
  });

  it("handles quoted names, semicolons, comments, blank lines and a BOM", () => {
    const rows = parseNetworkList(
      '\uFEFF# comment\n\nnetwork;name;vlan\n10.1.0.0/24;"Lab, east";"VLAN 7"\n',
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, "Lab, east");
    assert.equal(rows[0].vlan, "7");
  });

  it("flags bad rows with a reason and keeps the good ones", () => {
    const rows = parseNetworkList(
      "10.1.0.0/24,A\nnot-a-network,B\n10.1.0.0/24,C\n10.9.9.9/33,D\n,E",
    );
    assert.equal(rows[0].error, null);
    assert.ok(rows[1].error);
    assert.equal(rows[2].error, "Listed more than once");
    assert.ok(rows[3].error);
    assert.equal(rows[4].error, "Missing network");
  });

  it("normalizes a host address to its network", () => {
    assert.equal(parseNetworkList("10.1.0.77/24")[0].cidr, "10.1.0.0/24");
  });
});

const nets: IpamNet[] = [
  {
    id: "a",
    cidr: "10.0.0.0/16",
    name: "Campus",
    vlan: "",
    parentId: null,
    scannedAt: null,
    hosts: [],
  },
  {
    id: "b",
    cidr: "10.0.1.0/24",
    name: '=HYPERLINK("x")',
    vlan: "5",
    parentId: "a",
    scannedAt: "2026-10-10T10:00:00Z",
    hosts: [
      {
        ip: "10.0.1.5",
        status: "up",
        hostname: "sw1",
        mac: "aa:bb:cc:dd:ee:ff",
        seenAt: "2026-10-10T10:00:00Z",
      },
      {
        ip: "10.0.1.9",
        status: "down",
        hostname: null,
        mac: null,
        seenAt: "2026-10-10T10:00:00Z",
        lastUpAt: "2026-10-01T00:00:00Z",
      },
    ],
    addresses: { "10.0.1.1": { note: "Gateway, core", reserved: true } },
  },
];

describe("exports", () => {
  it("writes networks with parent, usage and a spreadsheet-safe name, and reads back what it wrote", () => {
    const csv = networksToCsv(nets);
    const lines = csv.trim().split("\r\n");
    assert.equal(lines[0], "network,name,vlan,parent,used,total,last_scan");
    assert.equal(lines[1].startsWith("10.0.0.0/16,Campus,,,"), true);
    assert.ok(lines[2].includes("10.0.1.0/24"));
    assert.ok(lines[2].includes("'=HYPERLINK"), "formula-looking names are quoted");
    assert.ok(lines[2].includes(",10.0.0.0/16,2,254,"), "reserved + up addresses count as used");

    const back = parseNetworkList(csv);
    assert.deepEqual(
      back.map((r) => [r.cidr, r.name, r.vlan, r.error]),
      [
        ["10.0.0.0/16", "Campus", "", null],
        ["10.0.1.0/24", '=HYPERLINK("x")', "5", null],
      ],
    );
  });

  it("writes hosts together with reserved addresses and notes", () => {
    const lines = hostsToCsv(nets[1]).trim().split("\r\n");
    assert.equal(lines[0], "ip,status,hostname,mac,last_seen,reserved,note");
    assert.equal(lines[1], '10.0.1.1,reserved,,,,yes,"Gateway, core"');
    assert.equal(lines[2], "10.0.1.5,up,sw1,aa:bb:cc:dd:ee:ff,2026-10-10T10:00:00Z,,");
    assert.equal(lines[3], "10.0.1.9,down,,,2026-10-01T00:00:00Z,,");
  });
});
