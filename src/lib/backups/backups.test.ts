import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

type FakeSwitch = { close: () => void };
const { startFakeSwitch } = (await import("../../../scripts/fake-switch.mjs")) as unknown as {
  startFakeSwitch: (options: {
    port: number;
    host?: string;
    extraFile?: string | null;
  }) => Promise<FakeSwitch>;
};

const dir = await mkdtemp(path.join(tmpdir(), "backups-"));
process.chdir(dir);
const extra = path.join(dir, "extra.txt");
await writeFile(extra, "");
const fake = await startFakeSwitch({ port: 22922, host: "0.0.0.0", extraFile: extra });
process.env.PORTBEE_SSH_PORT = "22922";

const { runBackups, buildBody } = await import("./run.server.ts");
const { compare, overview, readVersion, versions } = await import("./store.server.ts");
const { saveSwitches } = await import("../switches/store.server.ts");
const { checkCommands, saveAccount, accountLogin, loadSettings } =
  await import("./settings.server.ts");
const { isDue, lastSlot, nextSlot } = await import("./scheduler.server.ts");

const login = { username: "backup", password: "backup-pass" };

test("backs up a switch every run, tells when the config changed, and shows the difference", async () => {
  await saveSwitches(["core-1 127.0.0.1"]);
  const first = await runBackups(
    ["core-1 127.0.0.1"],
    login,
    ["show running-config", "show version"],
    30,
    "manual",
    "malik",
  );
  assert.deepEqual(
    first.map((r) => [r.ok, r.changed]),
    [[true, true]],
    JSON.stringify(first),
  );

  const [v1] = await versions("127.0.0.1");
  const text = await readVersion("127.0.0.1", v1.id);
  assert.match(
    text,
    /! ===== show running-config =====\n! \nCurrent configuration|hostname core-1/,
  );
  assert.doesNotMatch(text, /Building configuration/);
  assert.match(text, /! ===== show version =====\nCisco IOS Software/);
  assert.doesNotMatch(text, /core-1#/, "prompts are not saved");

  // Same config again (only the "last change" timestamp differs): a copy is saved, marked unchanged.
  await new Promise((r) => setTimeout(r, 1100));
  const again = await runBackups(
    ["core-1 127.0.0.1"],
    login,
    ["show running-config", "show version"],
    30,
    "manual",
    "malik",
  );
  assert.equal(again[0].changed, false);
  const two = await versions("127.0.0.1");
  assert.equal(two.length, 2);
  assert.deepEqual(
    two.map((v) => v.changed),
    [false, true],
  );

  // A real change is marked, and the comparison shows it.
  await writeFile(extra, "interface Vlan99\n description new mgmt");
  const third = await runBackups(
    ["core-1 127.0.0.1"],
    login,
    ["show running-config"],
    30,
    "scheduled",
    null,
  );
  assert.equal(third[0].changed, true);
  const [newest, older] = await versions("127.0.0.1");
  assert.equal(newest.how, "scheduled");
  const diff = await compare("127.0.0.1", older.id, newest.id);
  assert.ok(diff.some((line) => line.kind === "add" && line.text === "interface Vlan99"));

  const [row] = await overview();
  assert.equal(row.versions, 3);
  assert.equal(row.lastOk, true);
});

test("the 11 standard commands: every section saved; clock and logs never count as a change", async () => {
  const { DEFAULT_COMMANDS } = await import("./types.ts");
  const { sectionsOf } = await import("./run.server.ts");
  await writeFile(extra, "");
  await saveSwitches(["core-1 127.0.0.1", "access-9 127.0.0.2"]);
  const ip = "127.0.0.2"; // its own folder, so earlier versions do not interfere
  const first = await runBackups(
    [`access-9 ${ip}`],
    login,
    DEFAULT_COMMANDS,
    30,
    "manual",
    "malik",
  );
  assert.equal(first[0].ok, true, JSON.stringify(first));
  const [v1] = await versions(ip);
  const sections = sectionsOf(await readVersion(ip, v1.id));
  assert.deepEqual(
    sections.map((section) => section.command),
    DEFAULT_COMMANDS,
  );
  for (const section of sections) assert.ok(section.output.trim(), `${section.command} has output`);
  assert.match(sections.find((x) => x.command === "sh run")!.output, /^Current configuration/);
  assert.match(sections.find((x) => x.command === "sh ip int br")!.output, /Vlan1\s+10\.9\.0\.1/);
  assert.doesNotMatch(
    sections.at(-1)!.output,
    /terminal length|core-1[#>]/,
    "nothing after the last command leaks in",
  );

  // A second run a moment later: clock, logs, uptime and temperature differ, config does not.
  await new Promise((r) => setTimeout(r, 1100));
  const second = await runBackups(
    [`access-9 ${ip}`],
    login,
    DEFAULT_COMMANDS,
    30,
    "manual",
    "malik",
  );
  assert.equal(second[0].changed, false);
  const after = await versions(ip);
  assert.equal(after.length, 2, "every run keeps a copy");
  assert.equal(after[0].changed, false, "marked as the same config");
  assert.notEqual(
    sectionsOf(await readVersion(ip, after[0].id))[0].output,
    sections[0].output,
    "the clock section is the new one",
  );

  // A real config change makes a new version.
  await writeFile(extra, "interface Vlan50\n description added");
  const third = await runBackups(
    [`access-9 ${ip}`],
    login,
    DEFAULT_COMMANDS,
    30,
    "manual",
    "malik",
  );
  assert.equal(third[0].changed, true);
  await writeFile(extra, "");
});

test("clear errors for a bad login, a weak account and an unreachable switch", async () => {
  const bad = await runBackups(
    ["core-1 127.0.0.1"],
    { username: "backup", password: "nope" },
    ["show running-config"],
    30,
    "manual",
    null,
  );
  assert.equal(bad[0].error, "The switch refused the login.");
  const weak = await runBackups(
    ["core-1 127.0.0.1"],
    { username: "lowpriv", password: "lowpriv-pass" },
    ["show running-config"],
    30,
    "manual",
    null,
  );
  assert.match(weak[0].error ?? "", /privilege level 15/);
  process.env.PORTBEE_SSH_PORT = "22923";
  const down = await runBackups(
    ["gone 127.0.0.1"],
    login,
    ["show running-config"],
    30,
    "manual",
    null,
  );
  assert.match(down[0].error ?? "", /Nothing answered/);
  process.env.PORTBEE_SSH_PORT = "22922";
  assert.equal((await overview())[0].lastOk, false, "the last attempt's failure is remembered");
});

test("only read commands are allowed", () => {
  assert.deepEqual(checkCommands([" show  running-config ", "", "show vlan brief"]), [
    "show running-config",
    "show vlan brief",
  ]);
  assert.throws(() => checkCommands(["configure terminal"]), /only run commands that read/);
  assert.throws(() => checkCommands(["reload"]), /not allowed/);
  assert.throws(
    () => checkCommands(["show run | redirect flash:x", "write memory"]),
    /not allowed/,
  );
  assert.deepEqual(
    checkCommands(["sh run", "sh run", "sh logg"]),
    ["sh run", "sh logg"],
    "repeats are dropped",
  );
  assert.throws(() => checkCommands(["sh run | tee flash:x"]), /not allowed/);
  assert.throws(() => checkCommands(["sh run ; reload"]), /not allowed/);
  assert.throws(
    () => buildBody("core-1#show running-config\ncore-1#exit", ["show running-config"]),
    /returned nothing/,
  );
});

test("the backup account is stored encrypted", async () => {
  await saveAccount("backup", "backup-pass");
  const raw = await readFile(path.join(dir, "data", "backup-settings.json"), "utf8");
  assert.doesNotMatch(raw, /backup-pass/);
  assert.deepEqual(await accountLogin(), login);
  assert.equal((await loadSettings()).accountUser, "backup");
});

test("schedule: due times, catch-up after downtime, and off means off", async () => {
  const daily = { enabled: true, frequency: "daily" as const, time: "02:00", weekday: 0 };
  const now = new Date(2026, 9, 25, 10, 0); // Sun 25 Oct 2026, 10:00 local
  assert.equal(lastSlot(daily, now).getDate(), 25);
  assert.equal(nextSlot(daily, now).getDate(), 26);
  assert.equal(
    isDue(daily, new Date(2026, 9, 24, 2, 0).toISOString(), now),
    true,
    "missed run happens after a restart",
  );
  assert.equal(isDue(daily, new Date(2026, 9, 25, 2, 1).toISOString(), now), false);
  const weekly = { enabled: true, frequency: "weekly" as const, time: "03:30", weekday: 3 }; // Wednesdays
  assert.equal(lastSlot(weekly, now).getDay(), 3);
  assert.equal(nextSlot(weekly, now).getDate(), 28);

  assert.equal(
    isDue({ ...daily, enabled: false }, null, now),
    false,
    "a job switched off never runs",
  );
});

test("each run is a folder named with its date and time, holding every device", async () => {
  const { readdir, rm, mkdir } = await import("node:fs/promises");
  const root = path.join(dir, "data", "backups", "config");
  await rm(path.join(dir, "data", "backups"), { recursive: true, force: true });
  const devices = ["core-1 127.0.0.1", "access-9 127.0.0.2"];
  await runBackups(devices, login, ["show running-config"], 2, "manual", "malik");
  const [folder] = await readdir(root);
  assert.match(folder, /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/);
  const files = (await readdir(path.join(root, folder)))
    .filter((name) => name.endsWith(".txt"))
    .sort();
  assert.deepEqual(files, ["access-9_127.0.0.2.txt", "core-1_127.0.0.1.txt"]);

  // Keep 2: the third run removes the oldest copies, and their emptied folder.
  await new Promise((r) => setTimeout(r, 1100));
  await runBackups(devices, login, ["show running-config"], 2, "manual", "malik");
  await new Promise((r) => setTimeout(r, 1100));
  await runBackups(devices, login, ["show running-config"], 2, "manual", "malik");
  const folders = (await readdir(root)).sort();
  assert.equal(folders.length, 2);
  assert.ok(!folders.includes(folder), "the oldest run folder is gone");
  assert.equal((await versions("127.0.0.1")).length, 2);

  // A run where every device fails leaves no empty folder behind.
  await runBackups(
    ["gone nothing-here.invalid"],
    login,
    ["show running-config"],
    2,
    "manual",
    null,
  );
  assert.equal((await readdir(root)).length, 2);
  await mkdir(root, { recursive: true });
});

test("device names with underscores and IPv6 addresses are found again", async () => {
  const copies = await import("./copies.server.ts");
  const id = await copies.newRunFolder(new Date("2030-01-02T03:04:05"));
  const meta = {
    at: "2030-01-02T03:04:05Z",
    refreshedAt: null,
    changed: true,
    by: null,
    how: "manual" as const,
    commands: [],
    bytes: 1,
    vendor: "cisco" as const,
    hash: "h",
  };
  await copies.writeCopy(id, { ...meta, name: "core_a", ip: "fe80::1" }, "six");
  await copies.writeCopy(id, { ...meta, name: "core_b", ip: "10.1.1.1" }, "four");
  assert.equal(await copies.readCopy("fe80::1", id), "six");
  assert.equal(await copies.readCopy("10.1.1.1", id), "four");
  assert.deepEqual(await copies.copyIds("fe80::1"), [id]);
  await copies.deleteCopy("fe80::1", id);
  await copies.deleteCopy("10.1.1.1", id);
  assert.deepEqual(await copies.copyIds("10.1.1.1"), []);
});

test("backups saved before run folders are moved into them, keeping their details", async () => {
  const { mkdir, readdir, writeFile: write } = await import("node:fs/promises");
  const old = await mkdtemp(path.join(tmpdir(), "old-layout-"));
  const device = path.join(old, "data", "backups", "config", "10.9.9.9");
  await mkdir(device, { recursive: true });
  const at = "2026-10-01T06:30:00.000Z";
  await write(
    path.join(device, "2026-10-01T06-30-00-000Z.txt"),
    "! PortBee config backup of dist-1 (10.9.9.9)\nhostname dist-1\n",
  );
  await write(
    path.join(device, "2026-10-01T06-30-00-000Z.json"),
    JSON.stringify({
      at,
      by: "malik",
      how: "manual",
      commands: ["sh run"],
      bytes: 10,
      vendor: "cisco",
      hash: "x",
    }),
  );
  await write(
    path.join(device, "status.json"),
    JSON.stringify({ at, ok: true, error: null, name: "dist-1", ip: "10.9.9.9" }),
  );

  // The storage module reads its folder from the working directory, so load a fresh copy there.
  const here = process.cwd();
  process.chdir(old);
  try {
    const copies = (await import(
      `./copies.server.ts?${old}`
    )) as typeof import("./copies.server.ts");
    const ids = await copies.copyIds("10.9.9.9");
    assert.equal(ids.length, 1);
    assert.match(
      ids[0],
      /^2026-10-01_\d{2}-30-00$/,
      "named with the time it was taken (server time)",
    );
    assert.match((await copies.readCopy("10.9.9.9", ids[0]))!, /hostname dist-1/);
    const info = await copies.readCopyMeta("10.9.9.9", ids[0]);
    assert.equal(info?.by, "malik");
    assert.equal((await copies.readStatus("10.9.9.9"))?.name, "dist-1");
    const left = await readdir(path.join(old, "data", "backups", "config"));
    assert.deepEqual(left, [ids[0]], "the old per-device folder is gone");
    assert.ok(
      (await readdir(path.join(old, "data", "backups", "config", ids[0]))).includes(
        "dist-1_10.9.9.9.txt",
      ),
    );
  } finally {
    process.chdir(here);
  }
});

test.after(() => fake.close());

test("a run reports each step and its progress, live", async () => {
  const lines: { level: string; device: string | null; text: string }[] = [];
  const progress: number[] = [];
  const report = {
    log: (level: string, text: string, device: string | null = null) =>
      lines.push({ level, device, text }),
    progress: (done: number, total: number) => progress.push(done / total),
  };
  const commands = ["show running-config", "show version"];
  const results = await runBackups(
    ["core-1 127.0.0.1", "gone nothing-here.invalid"],
    login,
    commands,
    30,
    "manual",
    "malik",
    undefined,
    report,
  );
  assert.deepEqual(
    results.map((row) => row.ok),
    [true, false],
  );

  const texts = lines.map((line) => `${line.device ?? "-"} ${line.text}`);
  assert.match(texts[0], /Backing up 2 devices/);
  assert.ok(
    texts.some((text) => /^core-1 Connecting to 127\.0\.0\.1 \(Cisco\) as backup/.test(text)),
    texts.join("\n"),
  );
  assert.ok(texts.includes("core-1 1/2  show running-config"), texts.join("\n"));
  assert.ok(texts.includes("core-1 2/2  show version"), texts.join("\n"));
  assert.ok(lines.some((line) => line.device === "core-1" && line.level === "ok"));
  assert.ok(
    lines.some(
      (line) => line.device === "gone" && line.level === "error" && /Failed/.test(line.text),
    ),
  );
  // Only ever forward, ending at 100%.
  assert.deepEqual(
    progress,
    [...progress].sort((a, b) => a - b),
  );
  assert.equal(progress.at(-1), 1);
});

test("a run started as a job can be followed and cancelled", async () => {
  const { cancelJob, jobSnapshot, runningJob, startJob } = await import("./jobs.server.ts");
  const done = startJob("manual", "malik", (report, signal) =>
    runBackups(
      ["core-1 127.0.0.1"],
      login,
      ["show running-config"],
      30,
      "manual",
      "malik",
      signal,
      report,
    ),
  );
  assert.equal(runningJob()?.id, done.id);
  await done.finished;
  const finished = jobSnapshot(done.id)!;
  assert.equal(finished.state, "done");
  assert.equal(finished.done, finished.total);
  assert.equal(finished.results?.[0].ok, true);
  assert.equal(
    jobSnapshot(done.id, finished.next)!.log.length,
    0,
    "asking from the end returns only new lines",
  );
  assert.match(finished.log.at(-1)!.text, /Finished: 1 backed up, 0 failed/);

  const cancelled = startJob("manual", "malik", (report, signal) =>
    runBackups(
      ["core-1 127.0.0.1", "core-2 127.0.0.1"],
      login,
      ["show running-config"],
      30,
      "manual",
      "malik",
      signal,
      report,
    ),
  );
  assert.equal(cancelJob(cancelled.id), true);
  await cancelled.finished;
  const stopped = jobSnapshot(cancelled.id)!;
  assert.equal(stopped.state, "cancelled");
  assert.ok(
    stopped.log.some((line) => /Cancelled/.test(line.text)),
    JSON.stringify(stopped.log),
  );
  assert.equal(runningJob(), null);
  assert.equal(cancelJob(cancelled.id), false, "a finished run cannot be cancelled again");
});

test("several devices at once (E-5): every one is backed up, results in the list's order, and the log says so", async () => {
  const lines: string[] = [];
  const report = {
    log: (_level: string, text: string) => lines.push(text),
    progress: () => undefined,
  };
  const devices = [
    "one 127.0.0.11",
    "two 127.0.0.12",
    "three 127.0.0.13",
    "gone nothing-here.invalid",
    "four 127.0.0.14",
  ];
  const started = Date.now();
  const results = await runBackups(
    devices,
    login,
    ["show running-config"],
    30,
    "manual",
    "malik",
    undefined,
    report,
    3,
  );
  assert.deepEqual(
    results.map((row) => [row.name, row.ok]),
    [
      ["one", true],
      ["two", true],
      ["three", true],
      ["gone", false],
      ["four", true],
    ],
  );
  assert.match(lines[0], /Backing up 5 devices, 3 at a time/);
  assert.ok(Date.now() - started < 60_000);
  const settings = await loadSettings();
  assert.equal(settings.atOnce, 5, "five at once unless changed");
});
