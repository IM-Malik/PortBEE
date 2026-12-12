import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { childStrip, largestBlock, pathTo, scaleMarks, stripRows } from "./strips.ts";
import { ipToInt } from "../subnet/parse.ts";
import type { IpamNet } from "./types.ts";

const net = (id: string, cidr: string, parentId: string | null = null): IpamNet => ({
  id,
  cidr,
  name: id,
  vlan: "",
  parentId,
  scannedAt: null,
  hosts: [],
});

const nets = [
  net("main", "10.10.0.0/16"),
  net("dmz", "192.168.50.0/24"),
  net("users", "10.10.8.0/21", "main"),
  net("servers", "10.10.0.0/22", "main"),
  net("f1", "10.10.8.0/23", "users"),
  net("f2", "10.10.10.0/23", "users"),
];

describe("address-space strips", () => {
  it("puts children in address order with the free gaps between them", () => {
    const items = childStrip(nets[0], nets);
    assert.deepEqual(
      items.map((item) =>
        item.kind === "net" ? item.net.id : `free ${item.first}-${item.last} ${item.suggest}`,
      ),
      [
        "servers",
        "free 10.10.4.0-10.10.7.255 10.10.4.0/22",
        "users",
        "free 10.10.16.0-10.10.255.255 10.10.128.0/17",
      ],
    );
  });

  it("shows one row per level on the way to the selection", () => {
    assert.equal(stripRows(null, nets).length, 1);
    assert.deepEqual(
      stripRows("f2", nets).map((row) => row.parent?.id ?? "top"),
      ["top", "main", "users"],
    );
    // A selection with children of its own opens one more row.
    assert.equal(stripRows("users", nets).length, 3);
    assert.equal(stripRows("dmz", nets).length, 1);
    assert.deepEqual(
      stripRows(null, nets)[0].items.map((item) => item.kind === "net" && item.net.id),
      ["main", "dmz"],
    );
  });

  it("finds the biggest aligned block in a gap", () => {
    assert.equal(largestBlock(ipToInt("10.0.0.16"), ipToInt("10.0.0.255")), "10.0.0.128/25");
    assert.equal(largestBlock(ipToInt("10.0.0.3"), ipToInt("10.0.0.3")), "10.0.0.3/32");
  });

  it("follows the path and survives a loop in bad data", () => {
    assert.deepEqual(
      pathTo("f1", nets).map((row) => row.id),
      ["main", "users", "f1"],
    );
    const loop = [net("a", "10.0.0.0/24", "b"), net("b", "10.0.0.0/25", "a")];
    assert.equal(pathTo("a", loop).length, 2);
  });

  it("places children to scale for the true-scale bar", () => {
    const marks = scaleMarks(stripRows("users", nets)[1]);
    assert.deepEqual(
      marks.map((mark) => [mark.id, mark.left, mark.width]),
      [
        ["servers", 0, 1.5625],
        ["users", 3.125, 3.125],
      ],
    );
  });
});
