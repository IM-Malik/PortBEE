import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { findFreeBlocks } from "./free.ts";
import { parseCidr } from "./cidr.ts";

const range = (cidr: string) => {
  const parsed = parseCidr(cidr);
  if ("error" in parsed) throw new Error(parsed.error);
  return { start: parsed.start, end: parsed.end };
};

describe("findFreeBlocks", () => {
  it("returns every aligned block when nothing is in the way", () => {
    const { blocks, total } = findFreeBlocks(range("10.0.0.0/24"), [], 28, 100);
    assert.equal(total, 16);
    assert.equal(blocks[0].cidr, "10.0.0.0/28");
    assert.equal(blocks[15].cidr, "10.0.0.240/28");
    assert.equal(blocks[0].usable, 14);
    assert.equal(blocks[0].first, "10.0.0.1");
    assert.equal(blocks[0].last, "10.0.0.14");
  });

  it("skips space taken by existing networks", () => {
    const taken = [range("10.0.0.0/26"), range("10.0.0.128/26")];
    const { blocks, total } = findFreeBlocks(range("10.0.0.0/24"), taken, 28, 100);
    assert.equal(total, 8);
    assert.deepEqual(
      blocks.map((b) => b.cidr),
      [
        "10.0.0.64/28",
        "10.0.0.80/28",
        "10.0.0.96/28",
        "10.0.0.112/28",
        "10.0.0.192/28",
        "10.0.0.208/28",
        "10.0.0.224/28",
        "10.0.0.240/28",
      ],
    );
  });

  it("avoids a block that contains a single used address", () => {
    const used = [{ start: range("10.0.0.70/32").start, end: range("10.0.0.70/32").end }];
    const { blocks } = findFreeBlocks(range("10.0.0.64/26"), used, 28, 100);
    assert.deepEqual(
      blocks.map((b) => b.cidr),
      ["10.0.0.80/28", "10.0.0.96/28", "10.0.0.112/28"],
    );
  });

  it("only offers blocks that start on a real boundary", () => {
    // Free space begins at .8, so the first /29 is .8 but the first /28 is .16.
    const taken = [range("10.0.0.0/29")];
    assert.equal(findFreeBlocks(range("10.0.0.0/24"), taken, 29, 1).blocks[0].cidr, "10.0.0.8/29");
    assert.equal(findFreeBlocks(range("10.0.0.0/24"), taken, 28, 1).blocks[0].cidr, "10.0.0.16/28");
  });

  it("handles overlapping and touching occupied ranges", () => {
    const taken = [range("10.0.0.0/27"), range("10.0.0.16/28"), range("10.0.0.32/27")];
    const { blocks } = findFreeBlocks(range("10.0.0.0/24"), taken, 27, 2);
    assert.deepEqual(
      blocks.map((b) => b.cidr),
      ["10.0.0.64/27", "10.0.0.96/27"],
    );
  });

  it("returns nothing when the parent is full or the size is wrong", () => {
    assert.equal(findFreeBlocks(range("10.0.0.0/24"), [range("10.0.0.0/24")], 28).total, 0);
    assert.equal(findFreeBlocks(range("10.0.0.0/28"), [], 24).total, 0);
    assert.equal(findFreeBlocks(range("10.0.0.0/24"), [], 0).total, 0);
  });

  it("counts huge ranges without walking them", () => {
    const { blocks, total } = findFreeBlocks(range("10.0.0.0/8"), [range("10.1.0.0/16")], 24, 3);
    assert.equal(total, 65536 - 256);
    assert.deepEqual(
      blocks.map((b) => b.cidr),
      ["10.0.0.0/24", "10.0.1.0/24", "10.0.2.0/24"],
    );
  });

  it("treats /31 as two usable addresses", () => {
    const { blocks } = findFreeBlocks(range("10.0.0.0/30"), [], 31, 5);
    assert.equal(blocks.length, 2);
    assert.equal(blocks[0].usable, 2);
    assert.equal(blocks[0].first, "10.0.0.0");
    assert.equal(blocks[0].last, "10.0.0.1");
  });
});

it("check one block: free, taken (and by what), or not a subnet of the network", async () => {
  const { checkBlock } = await import("./free.ts");
  const { ipToInt } = await import("../subnet/parse.ts");
  const parent = { start: ipToInt("10.20.0.0"), end: ipToInt("10.20.255.255") };
  const children = [
    {
      cidr: "10.20.255.128/25",
      name: "Printers",
      start: ipToInt("10.20.255.128"),
      end: ipToInt("10.20.255.255"),
    },
  ];
  const used = [ipToInt("10.20.200.10"), ipToInt("10.20.200.20"), ipToInt("10.20.200.10")];
  const range = (a: string, b: string) => ({ start: ipToInt(a), end: ipToInt(b) });
  assert.deepEqual(checkBlock(parent, range("10.20.254.0", "10.20.254.63"), children, used), {
    status: "free",
  });
  assert.deepEqual(checkBlock(parent, range("10.20.255.192", "10.20.255.255"), children, used), {
    status: "taken",
    overlaps: [{ cidr: "10.20.255.128/25", name: "Printers" }],
    used: [],
  });
  assert.deepEqual(checkBlock(parent, range("10.20.200.0", "10.20.200.255"), children, used), {
    status: "taken",
    overlaps: [],
    used: ["10.20.200.10", "10.20.200.20"],
  });
  assert.deepEqual(checkBlock(parent, range("10.21.0.0", "10.21.0.255"), children, used), {
    status: "outside",
  });
  assert.deepEqual(
    checkBlock(parent, parent, children, used),
    { status: "outside" },
    "the whole network isn't a subnet of itself",
  );
});

it("free blocks can be listed from the end", async () => {
  const { findFreeBlocks } = await import("./free.ts");
  const { ipToInt } = await import("../subnet/parse.ts");
  const parent = { start: ipToInt("10.0.0.0"), end: ipToInt("10.0.0.255") };
  const taken = [{ start: ipToInt("10.0.0.224"), end: ipToInt("10.0.0.255") }];
  const last = findFreeBlocks(parent, taken, 28, 3, true);
  assert.deepEqual(
    last.blocks.map((block) => block.cidr),
    ["10.0.0.176/28", "10.0.0.192/28", "10.0.0.208/28"],
    "the last three, in address order",
  );
  assert.equal(last.total, 14);
  assert.deepEqual(
    findFreeBlocks(parent, taken, 28, 2).blocks.map((block) => block.cidr),
    ["10.0.0.0/28", "10.0.0.16/28"],
  );
});
