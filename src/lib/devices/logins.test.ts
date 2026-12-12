import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const {
  devicesReached,
  groupTick,
  isTicked,
  loginForDevice,
  loginLookup,
  toggleDevice,
  toggleGroup,
} = await import("./logins.ts");
import type { Inventory } from "./types.ts";

// Site 1 / Building A / (a1, a2) ; Site 1 / s1-core ; Firewalls / fw1 ; srv (no group)
const inv: Inventory = {
  groups: [
    { id: "site", name: "Site 1", parentId: null },
    { id: "bldA", name: "Building A", parentId: "site" },
    { id: "fw", name: "Firewalls", parentId: null },
  ],
  devices: [
    {
      name: "srv",
      ip: "10.0.0.9",
      vendor: "other",
      type: "server",
      customVendor: null,
      groupId: null,
    },
    {
      name: "s1-core",
      ip: "10.1.0.1",
      vendor: "cisco",
      type: "switch",
      customVendor: null,
      groupId: "site",
    },
    {
      name: "a1",
      ip: "10.1.1.1",
      vendor: "cisco",
      type: "switch",
      customVendor: null,
      groupId: "bldA",
    },
    {
      name: "a2",
      ip: "10.1.1.2",
      vendor: "cisco",
      type: "switch",
      customVendor: null,
      groupId: "bldA",
    },
    {
      name: "fw1",
      ip: "10.9.0.1",
      vendor: "fortigate",
      type: "switch",
      customVendor: null,
      groupId: "fw",
    },
  ],
};
const none: { groups: string[]; devices: string[]; excluded: string[] } = {
  groups: [],
  devices: [],
  excluded: [],
};
const L = (name: string, t: Partial<typeof none>) => ({ name, ...none, ...t });

test("which login a device uses: device before group, closest group, left-out devices, personal first", () => {
  const site = L("switch-admin", { groups: ["site"], excluded: ["10.1.1.2"] });
  const bld = L("building", { groups: ["bldA"] });
  const fw = L("fw-admin", { groups: ["fw"] });
  const one = L("a1-special", { devices: ["10.1.1.1"] });
  const shared = [site, bld, fw, one];
  const use = (ip: string, personal: typeof shared = []) =>
    loginForDevice(inv, ip, personal, shared)?.name ?? null;

  assert.equal(use("10.1.0.1"), "switch-admin", "from its group");
  assert.equal(use("10.1.1.1"), "a1-special", "ticked on the device itself beats any group");
  assert.equal(
    use("10.1.1.2"),
    "building",
    "left out of Site 1, so the next one (its own sub-group) applies",
  );
  assert.equal(use("10.9.0.1"), "fw-admin");
  assert.equal(use("10.0.0.9"), null, "nothing covers it");
  // The closest group wins: a1 without its own login uses Building A, not Site 1.
  assert.equal(loginForDevice(inv, "10.1.1.1", [], [site, bld])?.name, "building");
  // A personal login wins over a shared one, even a shared one on the device itself.
  assert.equal(use("10.1.1.1", [L("mine", { groups: ["site"] })]), "mine");
});

test("the fast lookup for many devices gives the same answers as the rules, and stays fast on big lists (E-6)", () => {
  const site = L("switch-admin", { groups: ["site"], excluded: ["10.1.1.2"] });
  const bld = L("building", { groups: ["bldA"] });
  const fw = L("fw-admin", { groups: ["fw"] });
  const one = L("a1-special", { devices: ["10.1.1.1"] });
  const mine = L("mine", { groups: ["bldA"], excluded: ["10.1.1.1"] });
  for (const [personal, shared] of [
    [[], [site, bld, fw, one]],
    [[mine], [site, bld, fw, one]],
    [[], [site, bld]],
  ] as const) {
    const lookup = loginLookup(inv, [...personal], [...shared]);
    for (const device of inv.devices) {
      assert.equal(
        lookup(device.ip)?.name ?? null,
        loginForDevice(inv, device.ip, [...personal], [...shared])?.name ?? null,
        device.ip,
      );
      for (const login of [...personal, ...shared])
        assert.equal(
          isTicked(inv, login, device.ip),
          devicesReached(inv, login).includes(device.ip),
        );
    }
  }
  // 5,000 devices in 250 groups, 10 logins: the whole Devices page coverage in well under a second.
  const big: Inventory = { groups: [], devices: [] };
  for (let g = 0; g < 250; g++)
    big.groups.push({
      id: `g${g}`,
      name: `G${g}`,
      parentId: g % 10 === 0 ? null : `g${g - (g % 10)}`,
    });
  for (let d = 0; d < 5000; d++)
    big.devices.push({
      name: `d${d}`,
      ip: `10.${Math.floor(d / 250)}.${d % 250}.1`,
      vendor: "cisco",
      type: "switch",
      customVendor: null,
      groupId: `g${d % 250}`,
    });
  const logins = Array.from({ length: 10 }, (_, i) =>
    L(`l${i}`, {
      groups: [`g${i * 20}`],
      devices: big.devices.slice(i * 300, i * 300 + 300).map((d) => d.ip),
    }),
  );
  const started = performance.now();
  const lookup = loginLookup(big, [], logins);
  for (const device of big.devices) lookup(device.ip);
  assert.ok(
    performance.now() - started < 1000,
    `took ${Math.round(performance.now() - started)} ms`,
  );
});

test("the tick-box tree: ticking groups and devices, leaving devices out, sub-groups under a ticked parent", () => {
  let t = toggleGroup(inv, none, "site");
  assert.deepEqual(devicesReached(inv, t).sort(), ["10.1.0.1", "10.1.1.1", "10.1.1.2"]);
  assert.equal(groupTick(inv, t, "site"), "all");

  // Untick one device inside: it is left out, the group stays ticked (so new devices there are covered).
  t = toggleDevice(inv, t, "10.1.1.2");
  assert.deepEqual(t.groups, ["site"]);
  assert.deepEqual(t.excluded, ["10.1.1.2"]);
  assert.equal(groupTick(inv, t, "site"), "some");
  assert.equal(groupTick(inv, t, "bldA"), "some");
  // Tick it again: back in.
  t = toggleDevice(inv, t, "10.1.1.2");
  assert.deepEqual(t.excluded, []);

  // Untick a whole sub-group while its parent stays ticked: everything in it is left out.
  t = toggleGroup(inv, t, "bldA");
  assert.deepEqual(devicesReached(inv, t), ["10.1.0.1"]);
  assert.equal(groupTick(inv, t, "bldA"), "none");
  // And tick it back.
  t = toggleGroup(inv, t, "bldA");
  assert.equal(groupTick(inv, t, "site"), "all");

  // A device outside any ticked group is added on its own.
  t = toggleDevice(inv, t, "10.9.0.1");
  assert.deepEqual(t.devices, ["10.9.0.1"]);
  assert.equal(groupTick(inv, t, "fw"), "all");
  // Untick the parent: everything under it goes, the firewall stays.
  t = toggleGroup(inv, t, "site");
  assert.deepEqual(devicesReached(inv, t), ["10.9.0.1"]);
});

test("the store: passwords encrypted, pages never see them, personal logins private, runs resolve per device", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "device-logins-"));
  await mkdir(path.join(dir, "data"));
  await writeFile(path.join(dir, "data", "devices.json"), JSON.stringify(inv));
  process.chdir(dir);
  const store = await import("./logins.server.ts");

  const shared = await store.saveLogin("shared", "admin", {
    id: null,
    name: "Switch admin",
    username: "netadmin",
    password: "S3cret!",
    groups: ["site"],
    devices: [],
    excluded: ["10.1.1.2"],
  });
  await store.saveLogin("personal", "omar", {
    id: null,
    name: "My fw",
    username: "omar",
    password: "omar-pw",
    groups: ["fw"],
    devices: [],
    excluded: [],
  });

  const onDisk = await readFile(path.join(dir, "data", "device-logins.json"), "utf8");
  assert.doesNotMatch(onDisk, /S3cret!|omar-pw/, "passwords are encrypted on disk");
  assert.doesNotMatch(
    JSON.stringify(await store.loginsFor("omar")),
    /S3cret!|omar-pw|"pass"/,
    "the pages never get a password",
  );
  assert.deepEqual(
    (await store.loginsFor("sara")).map((l) => l.name),
    ["Switch admin"],
    "someone else's personal login is invisible",
  );

  const forOmar = await store.loginResolver("omar");
  assert.deepEqual(forOmar("10.1.0.1"), {
    username: "netadmin",
    password: "S3cret!",
    name: "Switch admin",
  });
  assert.equal(forOmar("10.9.0.1")?.password, "omar-pw");
  assert.equal(forOmar("10.1.1.2"), null, "left out");
  const scheduled = await store.loginResolver(null);
  assert.equal(scheduled("10.9.0.1"), null, "scheduled runs use shared logins only");

  // A login typed for one run is used on every device instead.
  const typed = await store.loginsForRun("omar", { username: "once", password: "x" });
  assert.equal(typed("10.0.0.9")?.username, "once");

  // Editing with an empty password keeps the saved one.
  await store.saveLogin("shared", "admin", {
    id: shared.id,
    name: "Switch admin",
    username: "netadmin2",
    password: "",
    groups: ["site"],
    devices: [],
    excluded: [],
  });
  assert.deepEqual((await store.loginResolver(null))("10.1.0.1"), {
    username: "netadmin2",
    password: "S3cret!",
    name: "Switch admin",
  });
  await assert.rejects(
    store.saveLogin("shared", "admin", {
      id: null,
      name: "switch ADMIN",
      username: "x",
      password: "y",
      ...none,
    }),
    /already a login called/,
  );

  const coverage = await store.coverageFor("omar");
  assert.equal(coverage["10.9.0.1"]?.scope, "personal");
  assert.equal(coverage["10.1.1.1"]?.name, "Switch admin");
  assert.equal(coverage["10.0.0.9"], null);

  assert.equal(await store.deleteLogin("shared", "admin", shared.id), "Switch admin");
  assert.equal((await store.loginResolver(null))("10.1.0.1"), null);
});

test("the older saved logins are moved in once: Config Backups accounts and Buttons' personal logins", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "device-logins-old-"));
  await mkdir(path.join(dir, "data"));
  process.chdir(dir);
  await writeFile(path.join(dir, "data", "devices.json"), JSON.stringify(inv));
  const { seal } = await import("../crypto/secret-box.server.ts");
  await writeFile(
    path.join(dir, "data", "backup-settings.json"),
    JSON.stringify({
      account: { user: "backup", pass: seal("bk-pw") },
      vendorAccounts: { fortigate: { user: "fwbackup", pass: seal("fw-pw") } },
    }),
  );
  await writeFile(
    path.join(dir, "data", "buttons.json"),
    JSON.stringify({
      buttons: [
        { id: "b1", devices: [{ ip: "10.1.1.1" }] },
        { id: "b2", devices: [{ ip: "10.1.1.2" }, { ip: "10.0.0.9" }] },
      ],
    }),
  );
  await writeFile(
    path.join(dir, "data", "button-logins.json"),
    JSON.stringify({
      omar: {
        b1: { username: "omar", password: seal("o-pw") },
        b2: { username: "omar", password: seal("o-pw") },
      },
    }),
  );
  const store = await import("./logins.server.ts");
  const scheduled = await store.loginResolver(null);
  assert.deepEqual(scheduled("10.9.0.1"), {
    username: "fwbackup",
    password: "fw-pw",
    name: "FortiGate backup account",
  });
  assert.equal(scheduled("10.1.1.1")?.username, "backup", "the main account covers every group");
  assert.equal(scheduled("10.0.0.9")?.username, "backup", "and devices in no group");
  const omar = await store.loginResolver("omar");
  assert.equal(omar("10.1.1.2")?.password, "o-pw");
  assert.equal(omar("10.0.0.9")?.username, "omar", "personal first");
  assert.equal(
    (await store.loginsFor("omar")).filter((login) => login.scope === "personal").length,
    1,
    "one login for the same username and password",
  );
  // Only once: deleting a moved login doesn't bring it back.
  const backup = (await store.loginsFor("admin")).find((login) => login.name === "Backup account")!;
  await store.deleteLogin("shared", "admin", backup.id);
  assert.equal(
    (await store.loginsFor("admin")).some((login) => login.name === "Backup account"),
    false,
  );
});
