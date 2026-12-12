import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

type Flavor = "cisco" | "fortigate" | "aruba-wlc";
const { startFakeSwitch } = (await import("../../../scripts/fake-switch.mjs")) as unknown as {
  startFakeSwitch: (options: {
    port: number;
    host?: string;
    hostname?: string;
    extraFile?: string | null;
    flavor?: Flavor;
  }) => Promise<{ close: () => void }>;
};

const dir = await mkdtemp(path.join(tmpdir(), "vendors-"));
process.chdir(dir);
const extra = path.join(dir, "extra.txt");
await writeFile(extra, "");
// One fake per vendor. The SSH port is switched per test (it is one setting for the whole process).
const ports: Record<Flavor, number> = { cisco: 22961, fortigate: 22962, "aruba-wlc": 22963 };
const fakes = await Promise.all([
  startFakeSwitch({ port: ports.cisco, host: "0.0.0.0", extraFile: extra }),
  startFakeSwitch({
    port: ports.fortigate,
    host: "0.0.0.0",
    hostname: "edge-fw",
    extraFile: extra,
    flavor: "fortigate",
  }),
  startFakeSwitch({
    port: ports["aruba-wlc"],
    host: "0.0.0.0",
    hostname: "wlc-1",
    extraFile: extra,
    flavor: "aruba-wlc",
  }),
]);
const use = (flavor: Flavor) => (process.env.PORTBEE_SSH_PORT = String(ports[flavor]));

const { parseSwitchLine, cleanSwitchLines } = await import("../switches/parse.ts");
const { supports, vendorProfile } = await import("./catalog.ts");
const { runBackups } = await import("../backups/run.server.ts");
const { versions, readVersion, compare, overview } = await import("../backups/store.server.ts");
const settings = await import("../backups/settings.server.ts");
const { sectionsOf } = await import("../backups/sections.ts");

const login = { username: "backup", password: "backup-pass" };

test("device lines: the vendor word is optional, Cisco is the default, aliases work", () => {
  assert.deepEqual(parseSwitchLine("access-1 10.0.0.1"), {
    name: "access-1",
    ip: "10.0.0.1",
    vendor: "cisco",
  });
  assert.deepEqual(parseSwitchLine("10.0.0.2"), { name: "", ip: "10.0.0.2", vendor: "cisco" });
  assert.deepEqual(parseSwitchLine("edge fw 10.0.0.3 FortiGate"), {
    name: "edge fw",
    ip: "10.0.0.3",
    vendor: "fortigate",
  });
  assert.deepEqual(parseSwitchLine("wlc-1 10.0.0.4 wlc"), {
    name: "wlc-1",
    ip: "10.0.0.4",
    vendor: "aruba-wlc",
  });
  assert.deepEqual(parseSwitchLine("10.0.0.5 fgt"), {
    name: "",
    ip: "10.0.0.5",
    vendor: "fortigate",
  });
  // Tidying writes the canonical word and leaves Cisco out.
  assert.deepEqual(
    cleanSwitchLines(["fw  10.0.0.3  fortinet", "sw 10.0.0.1 cisco", "wlc 10.0.0.4 arubaos"]),
    ["fw 10.0.0.3 fortigate", "sw 10.0.0.1", "wlc 10.0.0.4 aruba-wlc"],
  );
  assert.equal(supports("fortigate", "macLookup"), false);
  assert.equal(supports("fortigate", "configBackup"), true);
  assert.equal(supports("cisco", "portSecurity"), true);
});

test("FortiGate: pages are answered, commands are not typed into the pager, secrets do not count as changes", async () => {
  use("fortigate");
  const commands = vendorProfile("fortigate").backup.defaultCommands;
  const first = await runBackups(
    ["edge-fw 127.0.0.1 fortigate"],
    login,
    { cisco: [], fortigate: commands, "aruba-wlc": [], other: [] },
    30,
    "manual",
    "malik",
  );
  assert.equal(first[0].ok, true, JSON.stringify(first));
  const [v1] = await versions("127.0.0.1");
  assert.equal(v1.vendor, "fortigate");
  const text = await readVersion("127.0.0.1", v1.id);
  const sections = sectionsOf(text);
  assert.deepEqual(
    sections.map((section) => section.command),
    commands,
  );
  for (const section of sections) assert.ok(section.output.trim(), `${section.command} is empty`);
  const config = sections.find((section) => section.command === "show")!.output;
  // The whole config came through all pages, with its indentation intact and no pager left.
  assert.match(config, /^config system global$/m);
  assert.match(config, /^ {4}edit "internal6"$/m);
  assert.match(config, /^ {8}set action accept$/m);
  assert.doesNotMatch(text, /--More--/);
  assert.doesNotMatch(text, /edge-fw #/);
  assert.match(text, /Fortinet FortiGate/);

  // Shown again, every ENC value and #conf_file_ver differ, but that is not a change.
  const again = await runBackups(
    ["edge-fw 127.0.0.1 fortigate"],
    login,
    { cisco: [], fortigate: ["show"], "aruba-wlc": [], other: [] },
    30,
    "manual",
    "malik",
  );
  assert.equal(again[0].changed, false, "random-salted secrets are not a change");

  await writeFile(extra, "set logtraffic all");
  const third = await runBackups(
    ["edge-fw 127.0.0.1 fortigate"],
    login,
    { cisco: [], fortigate: ["show"], "aruba-wlc": [], other: [] },
    30,
    "manual",
    "malik",
  );
  assert.equal(third[0].changed, true);
  const [newest, older] = await versions("127.0.0.1");
  const diff = await compare("127.0.0.1", older.id, newest.id);
  assert.deepEqual(
    diff.filter((line) => line.kind !== "same").map((line) => `${line.kind} ${line.text.trim()}`),
    ["add set logtraffic all"],
  );
  await writeFile(extra, "");
});

test("FortiGate: an account that may not read the config gets a clear message", async () => {
  use("fortigate");
  const result = await runBackups(
    ["fw2 127.0.0.2 fortigate"],
    { username: "lowpriv", password: "lowpriv-pass" },
    ["show"],
    30,
    "manual",
    null,
  );
  assert.equal(result[0].ok, false);
  assert.match(result[0].error ?? "", /firewall would not run "show".*super_admin_readonly/);
});

test("Aruba controller: no paging, both exits, config in enable mode only", async () => {
  use("aruba-wlc");
  const commands = vendorProfile("aruba-wlc").backup.defaultCommands;
  const started = Date.now();
  const first = await runBackups(
    ["wlc-1 127.0.0.3 aruba-wlc"],
    login,
    commands,
    30,
    "manual",
    null,
  );
  assert.equal(first[0].ok, true, JSON.stringify(first));
  assert.ok(Date.now() - started < 30_000, "the session ends after the second exit");
  const [v1] = await versions("127.0.0.3");
  const text = await readVersion("127.0.0.3", v1.id);
  const config = sectionsOf(text).find(
    (section) => section.command === "show running-config",
  )!.output;
  assert.match(config, /^hostname "wlc-1"$/m);
  assert.match(config, /wlan virtual-ap "corp-8"/);
  assert.doesNotMatch(config, /Building Configuration/);
  assert.doesNotMatch(text, /\(wlc-1\) #/);

  const again = await runBackups(
    ["wlc-1 127.0.0.3 aruba-wlc"],
    login,
    commands,
    30,
    "manual",
    null,
  );
  assert.equal(again[0].changed, false, "clock and uptime are not a change");

  const low = await runBackups(
    ["wlc-2 127.0.0.4 aruba-wlc"],
    { username: "lowpriv", password: "lowpriv-pass" },
    commands,
    30,
    "manual",
    null,
  );
  assert.match(
    low[0].error ?? "",
    /wireless controller would not run "show running-config".*enable/,
  );
});

test("commands are checked against each vendor's rules", () => {
  assert.deepEqual(
    settings.checkCommands(["get system status", "show", "show full-configuration"], "fortigate"),
    ["get system status", "show", "show full-configuration"],
  );
  assert.throws(
    () => settings.checkCommands(["execute reboot"], "fortigate"),
    /FortiGate backups only run commands that read: show or get/,
  );
  assert.throws(
    () => settings.checkCommands(["diagnose sys kill 11 1"], "fortigate"),
    /not allowed/,
  );
  assert.throws(
    () => settings.checkCommands(["write memory"], "aruba-wlc"),
    /Aruba WLC backups only run commands that read: show/,
  );
  assert.throws(() => settings.checkCommands(["get system status"], "cisco"), /not allowed/);
});

test("Other: any SSH device, config backups only, read-only commands from common CLIs", async () => {
  assert.deepEqual(parseSwitchLine("box 10.0.0.9 other"), {
    name: "box",
    ip: "10.0.0.9",
    vendor: "other",
  });
  assert.deepEqual(parseSwitchLine("box 10.0.0.9 generic"), {
    name: "box",
    ip: "10.0.0.9",
    vendor: "other",
  });
  assert.equal(supports("other", "configBackup"), true);
  assert.equal(supports("other", "macLookup"), false);
  assert.deepEqual(
    settings.checkCommands(
      [
        "show running-config",
        "display current-configuration",
        "/export",
        "/ip address print",
        "get system status",
      ],
      "other",
    ),
    [
      "show running-config",
      "display current-configuration",
      "/export",
      "/ip address print",
      "get system status",
    ],
  );
  for (const bad of ["reload", "write memory", "configure terminal", "/system reboot", "showx"]) {
    assert.throws(
      () => settings.checkCommands([bad], "other"),
      /not allowed|only run commands that read/,
      bad,
    );
  }

  // Backed up one command at a time, with no paging command sent first.
  use("cisco");
  const done = await runBackups(
    ["box 127.0.0.9 other"],
    login,
    vendorProfile("other").backup.defaultCommands,
    30,
    "manual",
    null,
  );
  assert.equal(done[0].ok, true, JSON.stringify(done));
  const [v1] = await versions("127.0.0.9");
  assert.equal(v1.vendor, "other");
  const text = await readVersion("127.0.0.9", v1.id);
  assert.match(
    sectionsOf(text).find((section) => section.command === "show running-config")!.output,
    /^hostname /m,
  );
  assert.doesNotMatch(text, /terminal length/);
});

test("commands and accounts per vendor; old Cisco settings carry over", async () => {
  // Settings written before vendors kept one Cisco list in "commands".
  await settings.updateStore(() => ({ commands: ["sh run", "sh ver"] }));
  let current = await settings.loadSettings();
  assert.deepEqual(current.commands.cisco, ["sh run", "sh ver"]);
  assert.deepEqual(current.commands.fortigate, vendorProfile("fortigate").backup.defaultCommands);
  current = await settings.saveCommands("fortigate", ["show", "get system status"]);
  assert.deepEqual(current.commands.fortigate, ["show", "get system status"]);
  assert.deepEqual(current.commands.cisco, ["sh run", "sh ver"]);
  current = await settings.resetCommands("cisco");
  assert.deepEqual(current.commands.cisco, vendorProfile("cisco").backup.defaultCommands);
  assert.deepEqual(current.commands.fortigate, ["show", "get system status"]);

  await settings.saveAccount("netops", "switch-pass");
  await settings.saveAccount("fw-backup", "fw-pass", "fortigate");
  current = await settings.loadSettings();
  assert.equal(current.accountUser, "netops");
  assert.deepEqual(current.vendorAccounts, { fortigate: "fw-backup" });
  assert.deepEqual(await settings.accountLogin("fortigate"), {
    username: "fw-backup",
    password: "fw-pass",
  });
  assert.deepEqual(await settings.accountLogin("aruba-wlc"), {
    username: "netops",
    password: "switch-pass",
  });
  const resolve = await settings.accountLogins();
  assert.equal(resolve("fortigate")?.username, "fw-backup");
  assert.equal(resolve("cisco")?.username, "netops");
  await settings.clearAccount("fortigate");
  assert.deepEqual((await settings.loadSettings()).vendorAccounts, {});
});

test("one device inventory: the old lists are merged once; Config Backups lists every device, the switch tools only Cisco", async () => {
  const devices = await import("../backups/devices.server.ts");
  const { loadSwitches } = await import("../switches/store.server.ts");
  const { applyChange } = await import("../devices/change.server.ts");
  const { loadInventory } = await import("../devices/store.server.ts");
  const { writeFile: write, mkdir } = await import("node:fs/promises");
  await mkdir(path.join(dir, "data"), { recursive: true });

  // An older install: the switch list with a group and a vendor picked in backups, and a backups-only firewall.
  await write(
    path.join(dir, "data", "switches.json"),
    JSON.stringify({
      switches: ["access-1 10.0.0.1", "access-2 10.0.0.3"],
      groups: { "10.0.0.1": "Core" },
    }),
  );
  await write(
    path.join(dir, "data", "backup-devices.json"),
    JSON.stringify({
      vendors: { "10.0.0.3": "aruba-wlc" },
      extra: [{ name: "edge-fw", ip: "10.0.0.2", vendor: "fortigate", group: "Firewalls" }],
    }),
  );
  const moved = await loadInventory();
  assert.deepEqual(
    moved.devices.map((row) => [row.name, row.vendor]),
    [
      ["access-2", "aruba-wlc"],
      ["access-1", "cisco"],
      ["edge-fw", "fortigate"],
    ],
    "in the order shown: no group first, then each group",
  );
  assert.deepEqual(
    moved.groups.map((group) => group.name),
    ["Core", "Firewalls"],
  );
  assert.deepEqual(
    await loadSwitches(),
    ["access-1 10.0.0.1"],
    "only Cisco switches reach Switch lookup and Port security",
  );
  assert.deepEqual(
    (await devices.listBackupDevices()).map((row) => [row.ip, row.group]),
    [
      ["10.0.0.3", ""],
      ["10.0.0.1", "Core"],
      ["10.0.0.2", "Firewalls"],
    ],
  );
  assert.deepEqual(await devices.backupLines(), [
    "access-2 10.0.0.3 aruba-wlc",
    "access-1 10.0.0.1",
    "edge-fw 10.0.0.2 fortigate",
  ]);

  // Changes made on the Devices page.
  await applyChange({
    action: "add-device",
    type: "switch",
    name: "wlc 1",
    ip: "10.0.0.4",
    vendor: "aruba-wlc",
    groupId: null,
  });
  await assert.rejects(
    applyChange({
      action: "add-device",
      type: "switch",
      name: "dup",
      ip: "10.0.0.4",
      vendor: "cisco",
      groupId: null,
    }),
    /already in the list as wlc-1/,
  );
  await applyChange({
    action: "edit-device",
    type: "switch",
    ip: "10.0.0.3",
    name: "access-2",
    newIp: "10.0.0.3",
    vendor: "cisco",
    groupId: null,
  });
  assert.deepEqual(await loadSwitches(), ["access-2 10.0.0.3", "access-1 10.0.0.1"]);
  await applyChange({ action: "delete-devices", ips: ["10.0.0.4"] });

  // A run can pick a login per device (here: by vendor).
  use("fortigate");
  await applyChange({
    action: "add-device",
    type: "switch",
    name: "lab-fw",
    ip: "127.0.0.12",
    vendor: "fortigate",
    groupId: null,
  });
  const results = await runBackups(
    await devices.onlyBackupDevices(["127.0.0.12"]),
    (_ip, vendor) => (vendor === "fortigate" ? login : null),
    (await settings.loadSettings()).commands,
    30,
    "scheduled",
    null,
  );
  assert.equal(results[0].ok, true, JSON.stringify(results));
  const missing = await runBackups(
    ["access-1 10.0.0.1"],
    () => null,
    ["sh run"],
    30,
    "scheduled",
    null,
  );
  assert.match(missing[0].error ?? "", /No login for this device/);
  assert.equal((await overview()).find((row) => row.ip === "127.0.0.12")?.vendor, "fortigate");
});

test.after(() => {
  for (const fake of fakes) fake.close();
});
