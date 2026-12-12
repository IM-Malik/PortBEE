import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const { buildTree, diffInventory, displayOrder, fromText, groupPath, toText } =
  await import("./tree.ts");
const { applyChange } = await import("./change.server.ts");
const { loadInventory } = await import("./store.server.ts");

let n = 0;
const ids = () => `g${++n}`;

async function freshFolder(files: Record<string, unknown> = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "devices-"));
  await mkdir(path.join(dir, "data"));
  for (const [name, body] of Object.entries(files))
    await writeFile(path.join(dir, "data", name), JSON.stringify(body));
  process.chdir(dir);
  return dir;
}

const TEXT = [
  "lobby-sw 10.9.0.1 switch",
  "## Site 1",
  "### Building A",
  "#### Floor 1",
  "##### Closet 3",
  "a-f1-c3 10.1.1.3 switch cisco",
  "#### Floor 2",
  "a-f2 10.1.2.1 cisco",
  "### Building B",
  "b-1 10.2.0.1 router",
  "## Firewalls",
  "edge-fw 10.0.0.254 fortigate",
  "##",
  "spare 10.9.0.2 server",
].join("\n");

test("text form: groups inside groups as deep as written, read back the same", () => {
  const { inventory, problems } = fromText(TEXT, { groups: [], devices: [] }, ids);
  assert.deepEqual(problems, []);
  const tree = buildTree(inventory);
  assert.deepEqual(
    tree.devices.map((device) => device.name),
    ["lobby-sw", "spare"],
    "devices in no group first",
  );
  assert.equal(
    tree.groups[0].children[0].children[0].children[0].group.name,
    "Closet 3",
    "four levels deep",
  );
  const closet = inventory.devices.find((device) => device.ip === "10.1.1.3")!;
  assert.equal(groupPath(inventory, closet.groupId), "Site 1 / Building A / Floor 1 / Closet 3");
  assert.deepEqual(
    displayOrder(inventory).map((device) => device.name),
    ["lobby-sw", "spare", "a-f1-c3", "a-f2", "b-1", "edge-fw"],
    "the order shown, which the license limit counts in",
  );
  // Written back out and read again: the same inventory, with the same group ids.
  const again = fromText(toText(inventory), inventory, ids);
  assert.deepEqual(again.inventory, inventory);
});

test("text form: skipped levels, repeats and bad lines", () => {
  const { inventory, problems } = fromText(
    [
      "## Core",
      "##### Too deep",
      "x 10.0.0.1 switch",
      "## Core",
      "x 10.0.0.1 switch",
      "y 10.0.0.2 switch",
      "not a device line at all!",
    ].join("\n"),
    { groups: [], devices: [] },
    ids,
  );
  const x = inventory.devices.find((device) => device.ip === "10.0.0.1")!;
  assert.equal(
    groupPath(inventory, x.groupId),
    "Core / Too deep",
    "a header too deep goes one level down",
  );
  assert.equal(inventory.devices.length, 2, "a device listed twice keeps its first place");
  assert.equal(
    inventory.groups.filter((group) => group.name === "Core").length,
    1,
    "the same group twice is one group",
  );
  assert.match(problems[0], /Line 7/);
});

test("Devices page changes: groups nest, move, rename and delete without losing devices", async () => {
  await freshFolder();
  const change = (c: Parameters<typeof applyChange>[0]) => applyChange(c);
  await change({ action: "add-group", name: "Site 1", parentId: null });
  let inv = await loadInventory();
  const site = inv.groups[0].id;
  await change({ action: "add-group", name: "Building A", parentId: site });
  inv = await loadInventory();
  const building = inv.groups.find((group) => group.name === "Building A")!.id;
  await change({ action: "add-group", name: "Floor 1", parentId: building });
  await assert.rejects(
    change({ action: "add-group", name: "floor 1", parentId: building }),
    /already a group called "floor 1"/,
  );
  inv = await loadInventory();
  const floor = inv.groups.find((group) => group.name === "Floor 1")!.id;

  await change({
    action: "add-device",
    name: "access 1",
    ip: "10.1.1.1",
    type: "switch",
    vendor: "cisco",
    groupId: floor,
  });
  await change({
    action: "add-device",
    name: "core",
    ip: "10.0.0.1",
    type: "switch",
    vendor: "cisco",
    groupId: null,
  });
  inv = await loadInventory();
  assert.equal(
    inv.devices.find((device) => device.ip === "10.1.1.1")!.name,
    "access-1",
    "spaces in names become dashes",
  );
  assert.equal(
    groupPath(inv, inv.devices.find((device) => device.ip === "10.1.1.1")!.groupId),
    "Site 1 / Building A / Floor 1",
  );

  // A group cannot go inside itself or its own subgroups.
  await assert.rejects(
    change({ action: "move-group", id: site, parentId: floor }),
    /cannot go inside itself/,
  );
  // Moving and renaming.
  await change({ action: "move-group", id: floor, parentId: site });
  await change({ action: "rename-group", id: floor, name: "Ground floor" });
  inv = await loadInventory();
  assert.equal(
    groupPath(inv, inv.devices.find((device) => device.ip === "10.1.1.1")!.groupId),
    "Site 1 / Ground floor",
  );
  await change({ action: "move-devices", ips: ["10.0.0.1"], groupId: building });

  // Deleting a group moves what was in it up one level.
  await change({ action: "delete-group", id: site });
  inv = await loadInventory();
  assert.equal(inv.devices.length, 2, "no device is deleted with a group");
  assert.equal(
    groupPath(inv, inv.devices.find((device) => device.ip === "10.1.1.1")!.groupId),
    "Ground floor",
  );
  assert.equal(
    groupPath(inv, inv.devices.find((device) => device.ip === "10.0.0.1")!.groupId),
    "Building A",
  );

  // Edit as text replaces the whole list; group ids stay when their path does.
  const before = inv.groups.find((group) => group.name === "Building A")!.id;
  await change({
    action: "save-text",
    text: "## Building A\ncore 10.0.0.1 cisco\n### New\nn 10.5.5.5 switch",
  });
  inv = await loadInventory();
  assert.equal(inv.groups.find((group) => group.name === "Building A")!.id, before);
  assert.deepEqual(
    inv.devices.map((device) => device.ip),
    ["10.0.0.1", "10.5.5.5"],
  );
  await assert.rejects(change({ action: "save-text", text: "## A\n!!!" }), /Line 2/);
});

test("the license limit counts devices in the order shown, and the list cannot grow past it", async () => {
  await freshFolder();
  const twelve = Array.from({ length: 12 }, (_, i) => `sw${i} 10.1.0.${i} switch`).join("\n");
  await assert.rejects(applyChange({ action: "save-text", text: twelve }), /up to 10 devices/);
  await applyChange({ action: "save-text", text: twelve.split("\n").slice(0, 10).join("\n") });
  await assert.rejects(
    applyChange({
      action: "add-device",
      name: "x",
      ip: "10.9.9.9",
      type: "switch",
      vendor: "cisco",
      groupId: null,
    }),
    /up to 10 devices/,
  );
});

test("older installs: switches.json, its groups and Config Backups' list are moved in once; an old saved login is wiped", async () => {
  const dir = await freshFolder({
    "switches.json": {
      switches: ["core-1 10.0.0.1", "access-1 10.0.0.2"],
      groups: { "10.0.0.2": "Building A" },
    },
    "backup-devices.json": {
      vendors: { "10.0.0.1": "aruba-wlc" },
      extra: [{ name: "fw", ip: "10.0.0.3", vendor: "fortigate" }],
    },
  });
  const inv = await loadInventory();
  assert.deepEqual(
    inv.devices.map((device) => [device.ip, device.vendor, groupPath(inv, device.groupId)]),
    [
      ["10.0.0.1", "aruba-wlc", ""],
      ["10.0.0.3", "fortigate", ""],
      ["10.0.0.2", "cisco", "Building A"],
    ],
  );
  const saved = JSON.parse(await readFile(path.join(dir, "data", "devices.json"), "utf8"));
  assert.equal(saved.devices.length, 3);
  // Changing the old file afterwards changes nothing: it is read once.
  await writeFile(
    path.join(dir, "data", "switches.json"),
    JSON.stringify({ switches: ["new 10.7.7.7"] }),
  );
  assert.equal((await loadInventory()).devices.length, 3);

  const old = await freshFolder({
    "macfind.json": { switches: ["a 10.0.0.1"], username: "u", password: "p" },
  });
  assert.equal((await loadInventory()).devices.length, 1);
  assert.equal(
    "password" in JSON.parse(await readFile(path.join(old, "data", "macfind.json"), "utf8")),
    false,
  );
});

test("text form: # comments are ignored, addresses are checked, repeats are noted", () => {
  const { inventory, problems, notes } = fromText(
    [
      "# Site A",
      "#comment without a space",
      "## Site B",
      "core 10.0.0.1 switch",
      "dup 10.0.0.1 switch",
      "bad 10.0.0.300 switch",
      "host sw1.example.net server",
      "v6 fe80::1 fortigate",
      "## ",
      "x 10.0.0.2 switch",
    ].join("\n"),
    { groups: [], devices: [] },
    ids,
  );
  assert.deepEqual(
    inventory.groups.map((group) => group.name),
    ["Site B"],
    "a single # is a comment, not a group or a device",
  );
  assert.deepEqual(
    inventory.devices.map((device) => device.ip),
    ["10.0.0.2", "10.0.0.1", "sw1.example.net", "fe80::1"],
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^Line 6: "10\.0\.0\.300" is not an IP address/);
  assert.deepEqual(notes, ["Line 5: 10.0.0.1 is already on line 4; this line is left out."]);
  // Comments are not kept: written back out, they are gone.
  assert.doesNotMatch(toText(inventory), /Site A|comment/);
});

test("text form: the preview lists what is added, changed and removed", () => {
  const before = fromText(
    "## Core\ncore-1 10.0.0.1 cisco\naccess 10.0.0.2 cisco\nold 10.0.0.3 switch",
    { groups: [], devices: [] },
    ids,
  ).inventory;
  const after = fromText(
    "## Core\ncore-main 10.0.0.1 router cisco\n## Edge\naccess 10.0.0.2 switch fortigate\nnew 10.0.0.4 server",
    before,
    ids,
  ).inventory;
  const diff = diffInventory(before, after);
  assert.deepEqual(
    diff.added.map((device) => device.ip),
    ["10.0.0.4"],
  );
  assert.deepEqual(
    diff.removed.map((device) => device.name),
    ["old"],
  );
  assert.deepEqual(
    diff.changed.map((item) => [item.after.ip, item.what]),
    [
      ["10.0.0.1", ["name", "type"]],
      ["10.0.0.2", ["vendor", "group"]],
    ],
  );
  assert.deepEqual(diff.groupsAdded, ["Edge"]);
  assert.deepEqual(diff.groupsRemoved, []);
  assert.equal(diffInventory(before, before).changed.length, 0);
});

test("types and vendors: written in any order after the address; a type is needed", () => {
  const lists = { types: [{ id: "ups", name: "UPS" }], vendors: [{ id: "apc", name: "APC" }] };
  const { inventory, problems } = fromText(
    [
      "core 10.0.0.1 cisco switch",
      "fw 10.0.0.2 fortigate",
      "power 10.0.0.3 apc ups",
      "10.0.0.4 server",
      "lab box 10.0.0.5 other",
      "x 10.0.0.6",
      "y 10.0.0.7 juniper switch",
      "z 10.0.0.8 ssh",
    ].join("\n"),
    { groups: [], devices: [], ...lists },
    ids,
  );
  assert.deepEqual(
    inventory.devices.map((device) => [
      device.name,
      device.type,
      device.vendor,
      device.customVendor,
    ]),
    [
      ["core", "switch", "cisco", null],
      ["fw", "firewall", "fortigate", null],
      ["power", "ups", "other", "apc"],
      ["", "server", "other", null],
      ["lab-box", "other", "other", null],
    ],
  );
  assert.equal(problems.length, 3);
  assert.match(problems[0], /^Line 6: Add the device's type/);
  assert.match(problems[1], /^Line 7: "juniper" is not a type or vendor PortBee knows/);
  assert.match(problems[2], /^Line 8: Add the device's type/);
  // The added lists are kept, and the text reads back the same.
  assert.deepEqual(inventory.types, lists.types);
  const text = toText(inventory);
  assert.match(text, /^core 10\.0\.0\.1 switch cisco$/m);
  assert.match(text, /^power 10\.0\.0\.3 ups apc$/m);
  assert.match(text, /^10\.0\.0\.4 server$/m);
  assert.deepEqual(fromText(text, inventory, ids).inventory, inventory);
});

test("types and vendors: added, picked, renamed and removed on the Devices page", async () => {
  const dir = await freshFolder({
    // A list from before types: each device gets its vendor's usual type.
    "devices.json": {
      groups: [],
      devices: [
        { name: "a", ip: "10.0.0.1", vendor: "cisco", groupId: null },
        { name: "w", ip: "10.0.0.2", vendor: "aruba-wlc", groupId: null },
        { name: "s", ip: "10.0.0.3", vendor: "other", groupId: null },
      ],
    },
  });
  let inv = await loadInventory();
  assert.deepEqual(
    inv.devices.map((device) => device.type),
    ["switch", "wireless-controller", "other"],
  );

  await applyChange({ action: "add-kind", kind: "type", name: "Access point" });
  await applyChange({ action: "add-kind", kind: "vendor", name: "Ubiquiti" });
  await assert.rejects(
    applyChange({ action: "add-kind", kind: "type", name: "access-point" }),
    /too close to the type Access point/,
  );
  await assert.rejects(
    applyChange({ action: "add-kind", kind: "vendor", name: "Catalyst" }),
    /too close to the vendor Cisco/,
  );
  await assert.rejects(
    applyChange({ action: "add-kind", kind: "vendor", name: "Router" }),
    /already a type called Router/,
  );
  const { summary } = await applyChange({
    action: "add-device",
    name: "ap1",
    ip: "10.0.0.9",
    type: "access-point",
    vendor: "ubiquiti",
    groupId: null,
  });
  assert.match(summary, /Access point, Ubiquiti/);
  await assert.rejects(
    applyChange({
      action: "add-device",
      name: "x",
      ip: "10.0.0.10",
      type: "printer",
      vendor: "",
      groupId: null,
    }),
    /type was removed/,
  );
  inv = await loadInventory();
  assert.deepEqual(
    inv.devices.find((device) => device.ip === "10.0.0.9"),
    {
      name: "ap1",
      ip: "10.0.0.9",
      type: "access-point",
      vendor: "other",
      customVendor: "ubiquiti",
      groupId: null,
    },
  );

  // A used one can't be removed; a renamed one takes its devices along.
  await assert.rejects(
    applyChange({ action: "delete-kind", kind: "vendor", id: "ubiquiti" }),
    /1 device is still set to Ubiquiti \(ap1\)/,
  );
  await applyChange({ action: "rename-kind", kind: "vendor", id: "ubiquiti", name: "UniFi" });
  await applyChange({ action: "rename-kind", kind: "type", id: "access-point", name: "AP" });
  inv = await loadInventory();
  const ap = inv.devices.find((device) => device.ip === "10.0.0.9")!;
  assert.deepEqual([ap.type, ap.customVendor], ["ap", "unifi"]);
  assert.deepEqual(inv.vendors, [{ id: "unifi", name: "UniFi" }]);

  // Vendor "none" and back to Cisco.
  await applyChange({
    action: "edit-device",
    ip: "10.0.0.9",
    name: "ap1",
    newIp: "10.0.0.9",
    type: "ap",
    vendor: "",
    groupId: null,
  });
  await applyChange({ action: "delete-kind", kind: "vendor", id: "unifi" });
  inv = await loadInventory();
  assert.deepEqual(inv.vendors, []);
  assert.equal(inv.devices.find((device) => device.ip === "10.0.0.9")!.customVendor, null);
  // The saved file keeps the added type.
  const saved = JSON.parse(await readFile(path.join(dir, "data", "devices.json"), "utf8"));
  assert.deepEqual(saved.types, [{ id: "ap", name: "AP" }]);
});
