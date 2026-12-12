import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

type Fake = { close: () => void };
const { startFakeSwitch } = (await import("../../../scripts/fake-switch.mjs")) as unknown as {
  startFakeSwitch: (options: { port: number; host?: string }) => Promise<Fake>;
};

const dir = await mkdtemp(path.join(tmpdir(), "backup-jobs-"));
await mkdir(path.join(dir, "data"));
process.chdir(dir);
const fake = await startFakeSwitch({ port: 22981, host: "0.0.0.0" });
process.env.PORTBEE_SSH_PORT = "22981";

const jobs = await import("./saved-jobs.server.ts");
const { tick } = await import("./scheduler.server.ts");
const { versions } = await import("./store.server.ts");
const { saveSwitches } = await import("../switches/store.server.ts");
const { currentLimits, installLicense, removeLicense, setPublicKeyForTests } =
  await import("../license/store.server.ts");
const buttons = await import("../buttons/store.server.ts");

let keys = "";
async function license(plan: "pro" | "enterprise") {
  if (!keys) {
    keys = await mkdtemp(path.join(tmpdir(), "keys-"));
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    await writeFile(
      path.join(keys, "private.pem"),
      privateKey.export({ type: "pkcs8", format: "pem" }),
    );
    const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
    await writeFile(path.join(keys, "public.pem"), pem);
    setPublicKeyForTests(pem);
  }
  const script = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../scripts/license/license.mjs",
  );
  const out = execFileSync(
    process.execPath,
    [script, "issue", "--keys", keys, "--customer", "T", "--plan", plan, "--expires", "2099-01-01"],
    {
      encoding: "utf8",
    },
  );
  await installLicense(out.split("\n").find((line) => line.startsWith("PB1."))!);
}

const login = { username: "backup", password: "backup-pass" };
const manual = (name: string, devices: "all" | string[], login: "account" | "ask" = "ask") =>
  ({ name, kind: "manual", devices, login, schedule: null }) as const;

test("jobs need a license: none on Community, 15 on Pro, unlimited on Enterprise", async () => {
  await saveSwitches(["core-1 127.0.0.1", "core-2 127.0.0.2", "access-1 127.0.0.3"]);
  await assert.rejects(
    jobs.saveJob(manual("Core", ["127.0.0.1"]), await currentLimits(), "malik"),
    /need PortBee Pro or Enterprise/,
  );

  await license("pro");
  const pro = await currentLimits();
  assert.equal(pro.backupJobs, 15);
  for (let i = 0; i < 14; i++) await jobs.saveJob(manual(`job ${i}`, "all"), pro, "malik");
  await assert.rejects(
    jobs.saveJob({ ...manual("job 1", "all"), name: "JOB 1" }, pro, "malik"),
    /already a job called/,
  );
  await jobs.saveJob(manual("job 14", "all"), pro, "malik");
  await assert.rejects(
    jobs.saveJob(manual("sixteen", "all"), pro, "malik"),
    /up to 15 backup jobs/,
  );

  await license("enterprise");
  await jobs.saveJob(manual("sixteen", "all"), await currentLimits(), "malik");
  for (const job of await jobs.loadJobs()) await jobs.deleteJob(job.id);
});

test("a manual job backs up only its devices, with the clicker's login or the saved account", async () => {
  const limits = await currentLimits();
  const core = await jobs.saveJob(
    manual("Core", ["127.0.0.1", "127.0.0.2", "10.99.99.99"]),
    limits,
    "malik",
  );
  const lines: string[] = [];
  const report = {
    log: (_level: string, text: string) => lines.push(text),
    progress: () => undefined,
  };
  const results = await jobs.runJob(core, login, "malik", "manual", report);
  assert.deepEqual(
    results.map((row) => row.name).sort(),
    ["core-1", "core-2"],
    "access-1 is not in the job",
  );
  assert.ok(
    lines.some((line) => /no longer in the device list: 10\.99\.99\.99/.test(line)),
    lines.join("\n"),
  );
  assert.equal((await versions("127.0.0.3")).length, 0);
  const after = (await jobs.loadJobs()).find((job) => job.id === core.id)!;
  assert.deepEqual([after.lastRun?.ok, after.lastRun?.total], [2, 2]);

  // A job that doesn't ask uses each device's shared login (Devices page); a device with none says so.
  const account = await jobs.saveJob(
    manual("All, device logins", "all", "account"),
    limits,
    "malik",
  );
  const without = await jobs.runJob(account, null, "malik", "manual");
  assert.ok(
    without.every((row) => !row.ok && /No login for this device/.test(row.error ?? "")),
    JSON.stringify(without),
  );
  const { loadInventory } = await import("../devices/store.server.ts");
  const { saveLogin } = await import("../devices/logins.server.ts");
  const ips = (await loadInventory()).devices.map((device) => device.ip);
  await saveLogin("shared", "malik", {
    id: null,
    name: "Backup",
    username: login.username,
    password: login.password,
    groups: [],
    devices: ips,
    excluded: [],
  });
  const all = await jobs.runJob(account, null, "malik", "manual");
  assert.equal(all.length, 3, "every device, including ones added after the job was made");
});

test("scheduled jobs: each with its own devices and schedule, switched on and off", async () => {
  const limits = await currentLimits();
  const daily = { enabled: true, frequency: "daily" as const, time: "02:00", weekday: 0 };
  const nightly = await jobs.saveJob(
    {
      name: "Nightly access",
      kind: "scheduled",
      devices: ["127.0.0.3"],
      login: "ask",
      schedule: daily,
    },
    limits,
    "malik",
  );
  assert.equal(nightly.login, "account", "scheduled jobs always use the saved account");
  assert.ok(
    nightly.lastScheduledRun,
    "switched on now: counting starts now, no run for a time already past",
  );

  // Pretend the last run was two days ago: the next tick runs it, and only its device.
  const before = (await versions("127.0.0.3")).length;
  await jobs.markJobScheduled(nightly.id, new Date(Date.now() - 2 * 86400_000).toISOString());
  assert.equal(await tick(), "ran");
  assert.equal((await versions("127.0.0.3")).length, before + 1);
  assert.equal(await tick(), "idle", "not again until the next slot");

  // Off means off.
  await jobs.setJobEnabled(nightly.id, false, limits);
  await jobs.markJobScheduled(nightly.id, new Date(Date.now() - 2 * 86400_000).toISOString());
  assert.equal(await tick(), "idle");
  const on = await jobs.setJobEnabled(nightly.id, true, limits);
  assert.ok(
    Date.parse(on.lastScheduledRun!) > Date.now() - 60_000,
    "switching on starts counting from now",
  );
});

test("jobs past the limit are locked when a license ends; nothing is deleted", async () => {
  await removeLicense();
  const free = await currentLimits();
  const all = await jobs.loadJobs();
  assert.ok(all.length > 0);
  assert.match(jobs.jobLockReason(all, all[0].id, free)!, /need PortBee Pro or Enterprise/);
  // The scheduler leaves locked jobs alone.
  for (const job of all.filter((item) => item.schedule))
    await jobs.markJobScheduled(job.id, new Date(Date.now() - 2 * 86400_000).toISOString());
  assert.equal(await tick(), "idle");
  await license("pro");
});

test("Make a button for a job: it runs the job, counts as a button, and goes when the job goes", async () => {
  const limits = await currentLimits();
  const job = (await jobs.loadJobs()).find((item) => item.name === "Core")!;
  const button = await buttons.saveJobButton(job.id, "Back up Core", limits, "malik");
  assert.equal(button.backupJobId, job.id);
  assert.equal((await buttons.loadButtons()).length, 1);
  await assert.rejects(
    buttons.saveButton(
      {
        id: button.id,
        name: "x",
        devices: [{ name: "", ip: "1.1.1.1" }],
        commands: ["show clock"],
        login: { mode: "ask" },
      },
      limits,
      "malik",
    ),
    /runs a backup job/,
  );
  assert.deepEqual(await buttons.deleteJobButtons(job.id), ["Back up Core"]);
  assert.equal((await buttons.loadButtons()).length, 0);
});

test('the single schedule of older versions becomes the scheduled job "All devices"', async () => {
  const old = await mkdtemp(path.join(tmpdir(), "old-schedule-"));
  await mkdir(path.join(old, "data"));
  await writeFile(
    path.join(old, "data", "backup-settings.json"),
    JSON.stringify({
      schedule: { enabled: true, frequency: "weekly", time: "03:15", weekday: 5 },
      lastScheduledRun: "2026-11-01T03:15:00.000Z",
      keep: 12,
    }),
  );
  const here = process.cwd();
  process.chdir(old);
  try {
    const [job] = await jobs.loadJobs();
    assert.equal(job.name, "All devices");
    assert.equal(job.devices, "all");
    assert.deepEqual(job.schedule, {
      enabled: true,
      frequency: "weekly",
      time: "03:15",
      weekday: 5,
    });
    assert.equal(job.lastScheduledRun, "2026-11-01T03:15:00.000Z");
    const settings = JSON.parse(
      await readFile(path.join(old, "data", "backup-settings.json"), "utf8"),
    );
    assert.equal(settings.schedule.enabled, false, "the old schedule does not also run on its own");
    assert.equal(settings.keep, 12, "other settings are untouched");
  } finally {
    process.chdir(here);
  }
});

test("older jobs that still say whether to copy to a server load and run as before", async () => {
  const limits = await currentLimits();
  await jobs.saveJob(manual("Old", ["127.0.0.1"]), limits, "malik");
  const file = path.join(dir, "data", "backup-jobs.json");
  const stored = JSON.parse(await readFile(file, "utf8"));
  for (const job of stored.jobs) job.copy = { enabled: true, folder: "/old/place" };
  await writeFile(file, JSON.stringify(stored));
  const loaded = await jobs.loadJobs();
  assert.ok(loaded.length > 0);
  // Data storage is the one place backups go elsewhere now; the old choice is simply not used.
  const lines: string[] = [];
  const old = loaded.find((job) => job.name === "Old")!;
  await jobs.runJob(old, login, "malik", "manual", {
    log: (_l: string, text: string) => lines.push(text),
    progress: () => undefined,
  });
  assert.ok(!lines.some((line) => /copy|copied/i.test(line)), lines.join("\n"));
});

test("a job can log in with its own login, kept encrypted and never shown", async () => {
  const limits = await currentLimits();
  const base = { ...manual("Own login", ["127.0.0.1"]), login: "own" as const };
  await assert.rejects(
    jobs.saveJob({ ...base, ownLogin: { username: "", password: "x" } }, limits, "malik"),
    /username this job logs in with/,
  );
  await assert.rejects(
    jobs.saveJob({ ...base, ownLogin: { username: "backup", password: "" } }, limits, "malik"),
    /password this job logs in with/,
  );

  // A wrong password proves the job's own login is used, not the saved account.
  const wrong = await jobs.saveJob(
    { ...base, ownLogin: { username: "backup", password: "wrong" } },
    limits,
    "malik",
  );
  assert.notEqual(wrong.ownLogin?.password, "wrong", "stored encrypted");
  assert.equal(
    JSON.stringify(jobs.publicJob(wrong)).includes(wrong.ownLogin!.password),
    false,
    "the browser never gets it",
  );
  assert.deepEqual(jobs.publicJob(wrong).ownLogin, { username: "backup" });
  assert.equal((await jobs.runJob(wrong, null, "malik", "manual"))[0].ok, false);

  // Saving again with an empty password keeps the one saved before.
  const right = await jobs.saveJob(
    { ...base, id: wrong.id, ownLogin: { username: "backup", password: login.password } },
    limits,
    "malik",
  );
  const kept = await jobs.saveJob(
    { ...base, id: wrong.id, name: "Own login 2", ownLogin: { username: "backup", password: "" } },
    limits,
    "malik",
  );
  assert.equal(kept.ownLogin?.password, right.ownLogin?.password);
  assert.equal((await jobs.runJob(kept, null, "malik", "manual"))[0].ok, true);

  // Scheduled jobs keep their own login; one asking whoever clicks makes no sense there.
  const daily = { enabled: false, frequency: "daily" as const, time: "03:00", weekday: 0 };
  const own = await jobs.saveJob(
    {
      ...base,
      name: "Sched own",
      kind: "scheduled",
      schedule: daily,
      ownLogin: { username: "backup", password: "p" },
    },
    limits,
    "malik",
  );
  assert.equal(own.login, "own");
  const ask = await jobs.saveJob(
    { ...manual("Sched ask", ["127.0.0.1"]), kind: "scheduled", schedule: daily },
    limits,
    "malik",
  );
  assert.equal(ask.login, "account");
  for (const job of [kept, own, ask]) await jobs.deleteJob(job.id);
});

test("a job can run its own commands, held to the read-only rules", async () => {
  const limits = await currentLimits();
  const base = manual("Own commands", ["127.0.0.2"], "account");
  await assert.rejects(
    jobs.saveJob({ ...base, commands: { cisco: ["write memory"] } }, limits, "malik"),
    /Cisco: .*not allowed|Cisco: .*only run commands that read/,
  );
  await assert.rejects(
    jobs.saveJob({ ...base, commands: { cisco: ["  "] } }, limits, "malik"),
    /at least one command/,
  );
  const job = await jobs.saveJob(
    { ...base, commands: { cisco: [" sh clock ", "", "sh run"] } },
    limits,
    "malik",
  );
  assert.deepEqual(job.commands, { cisco: ["sh clock", "sh run"] });
  await jobs.runJob(job, null, "malik", "manual");
  const [latest] = await versions("127.0.0.2");
  assert.deepEqual(
    latest.commands,
    ["sh clock", "sh run"],
    "the job's commands, not the default ones",
  );
  await jobs.deleteJob(job.id);
});

test.after(async () => {
  await removeLicense();
  setPublicKeyForTests("");
  fake.close();
});
