import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { leafDescendants, rollup, usedAddresses } from "./stats.ts";
import { timeAgo } from "./time.ts";
import type { IpamNet } from "./types.ts";

const base = { name: "", vlan: "", scannedAt: null, hosts: [] as IpamNet["hosts"] };
const nets: IpamNet[] = [
  { ...base, id: "root", cidr: "10.0.0.0/16", parentId: null },
  { ...base, id: "mid", cidr: "10.0.0.0/22", parentId: "root" },
  { ...base, id: "leafA", cidr: "10.0.0.0/24", parentId: "mid" },
  { ...base, id: "leafB", cidr: "10.0.1.0/24", parentId: "mid" },
  {
    ...base,
    id: "leafC",
    cidr: "10.0.8.0/24",
    parentId: "root",
    hosts: [
      { ip: "10.0.8.5", status: "up", hostname: null, mac: null, seenAt: "x" },
      { ip: "10.0.8.6", status: "down", hostname: null, mac: null, seenAt: "x" },
    ],
    addresses: {
      "10.0.8.5": { note: "", reserved: true },
      "10.0.8.1": { note: "gateway", reserved: true },
      "10.0.8.9": { note: "just a note", reserved: false },
    },
  },
];

describe("usedAddresses / rollup", () => {
  it("counts up hosts and reserved addresses once each, and ignores down hosts and plain notes", () => {
    assert.deepEqual([...usedAddresses(nets[4])].sort(), ["10.0.8.1", "10.0.8.5"]);
    assert.deepEqual(rollup(nets[4], nets), { used: 2, total: 254 });
  });
  it("counts the space handed to child networks for a parent", () => {
    assert.deepEqual(rollup(nets[2], nets), { used: 0, total: 254 });
    assert.deepEqual(rollup(nets[1], nets), { used: 512, total: 1022 });
  });
});

describe("leafDescendants", () => {
  it("finds the scannable networks at any depth", () => {
    assert.deepEqual(
      leafDescendants(nets[0], nets)
        .map((n) => n.id)
        .sort(),
      ["leafA", "leafB", "leafC"],
    );
    assert.deepEqual(
      leafDescendants(nets[1], nets)
        .map((n) => n.id)
        .sort(),
      ["leafA", "leafB"],
    );
    assert.deepEqual(leafDescendants(nets[2], nets), []);
  });
});

describe("timeAgo", () => {
  const now = Date.parse("2026-10-10T12:00:00Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  it("speaks plainly", () => {
    assert.equal(timeAgo(null, now), "never");
    assert.equal(timeAgo("nonsense", now), "—");
    assert.equal(timeAgo(ago(20_000), now), "just now");
    assert.equal(timeAgo(ago(5 * 60_000), now), "5 min ago");
    assert.equal(timeAgo(ago(60 * 60_000), now), "1 hour ago");
    assert.equal(timeAgo(ago(5 * 3600_000), now), "5 hours ago");
    assert.equal(timeAgo(ago(24 * 3600_000), now), "1 day ago");
    assert.equal(timeAgo(ago(3 * 24 * 3600_000), now), "3 days ago");
  });
  it("never goes negative for a time slightly in the future", () => {
    assert.equal(timeAgo(new Date(now + 5000).toISOString(), now), "just now");
  });
});
