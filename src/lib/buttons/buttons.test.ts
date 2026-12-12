import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

type Fake = { close: () => void };
const { startFakeSwitch } = (await import("../../../scripts/fake-switch.mjs")) as unknown as {
  startFakeSwitch: (options: {
    port: number;
    host?: string;
    hostname?: string;
    flavor?: string;
  }) => Promise<Fake>;
};

const dir = await mkdtemp(path.join(tmpdir(), "buttons-"));
process.chdir(dir);
const cisco = await startFakeSwitch({ port: 22951, host: "127.0.0.1", hostname: "access-3" });
const forti = await startFakeSwitch({
  port: 22952,
  host: "127.0.0.1",
  hostname: "fw01",
  flavor: "fortigate",
});
const use = (port: number) => (process.env.PORTBEE_SSH_PORT = String(port));

const { runCommands } = await import("./shell.server.ts");
const store = await import("./store.server.ts");
const { startRun, liveRun, cancelRun } = await import("./runs.server.ts");
const { FREE_LIMITS, PLAN_LIMITS } = await import("../edition.ts");

const login = { username: "backup", password: "backup-pass" };
const pro = { ...FREE_LIMITS, name: "Pro license", ...PLAN_LIMITS.pro };

test("commands are typed one at a time, exactly as written, and the output comes back", async () => {
  use(22951);
  const seen: number[] = [];
  const output = await runCommands(
    "127.0.0.1",
    login,
    ["show clock", "show version"],
    undefined,
    (index) => seen.push(index),
  );
  assert.deepEqual(seen, [0, 1]);
  assert.match(output, /access-3#show clock/);
  assert.match(output, /access-3#show version\n.*Cisco IOS Software/s);
  assert.doesNotMatch(output, /terminal length/, "nothing is added to the commands");
});

test("a device that pages its output (--More--) is answered, so long output is complete", async () => {
  use(22952);
  const output = await runCommands("127.0.0.1", login, ["show", "get system status"], undefined);
  assert.match(output, /fw01 # show/);
  assert.match(output, /fw01 # get system status\n.*Version: FortiGate/s);
  assert.doesNotMatch(output, /--More--/);
});

test("a wrong login fails with a clear reason", async () => {
  use(22951);
  await assert.rejects(
    runCommands("127.0.0.1", { username: "backup", password: "wrong" }, ["show clock"]),
    /authentication/i,
  );
});

test("making buttons: checks, the saved password is encrypted, limits per plan", async () => {
  const free = { ...FREE_LIMITS };
  const base = {
    devices: [{ name: "access-3", ip: "127.0.0.1" }],
    commands: ["show clock", "", "  "],
  };
  await assert.rejects(
    store.saveButton({ ...base, name: " ", login: { mode: "ask" } }, free, "malik"),
    /Give the button a name/,
  );
  await assert.rejects(
    store.saveButton({ ...base, name: "x", devices: [], login: { mode: "ask" } }, free, "malik"),
    /at least one device/,
  );
  await assert.rejects(
    store.saveButton(
      { ...base, name: "x", commands: [" "], login: { mode: "ask" } },
      free,
      "malik",
    ),
    /at least one command/,
  );
  await assert.rejects(
    store.saveButton(
      { ...base, name: "x", login: { mode: "saved", username: "u", password: "" } },
      free,
      "malik",
    ),
    /password/,
  );

  const { button } = await store.saveButton(
    { ...base, name: "Clock", login: { mode: "saved", ...login } },
    free,
    "malik",
  );
  assert.deepEqual(button.commands, ["show clock"], "empty lines are dropped");
  const raw = await readFile(path.join(dir, "data", "buttons.json"), "utf8");
  assert.doesNotMatch(raw, /backup-pass/, "the password is never stored in plain text");
  assert.deepEqual(store.savedLogin(button), login);
  const shown = await store.publicButton(button);
  assert.deepEqual(
    shown.login,
    { mode: "saved", username: "backup" },
    "the page never gets the password",
  );

  // Editing with the password left empty keeps the saved one.
  const edited = await store.saveButton(
    {
      ...base,
      id: button.id,
      name: "Clock 2",
      login: { mode: "saved", username: "backup", password: "" },
    },
    free,
    "sara",
  );
  assert.deepEqual(store.savedLogin(edited.button), login);
  assert.equal(edited.button.createdBy, "malik");

  // Devices per button: 10 free, 50 on Pro.
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ name: "", ip: `10.0.0.${i + 1}` }));
  await assert.rejects(
    store.saveButton(
      { ...base, name: "Big", devices: many(11), login: { mode: "ask" } },
      free,
      "malik",
    ),
    /up to 10 devices per button/,
  );
  await store.saveButton(
    { ...base, name: "Big", devices: many(11), login: { mode: "ask" } },
    pro,
    "malik",
  );

  // Buttons: 10 free. The 11th is refused; the one with 11 devices is locked on the free plan.
  for (let i = (await store.loadButtons()).length; i < 10; i++)
    await store.saveButton({ ...base, name: `b${i}`, login: { mode: "ask" } }, free, "malik");
  await assert.rejects(
    store.saveButton({ ...base, name: "eleven", login: { mode: "ask" } }, free, "malik"),
    /up to 10 buttons/,
  );
  const all = await store.loadButtons();
  const big = all.find((item) => item.name === "Big")!;
  assert.match(store.lockReason(all, big.id, free)!, /runs on 11 devices/);
  assert.equal(store.lockReason(all, big.id, pro), null);
});

test("duplicating a button: same devices, commands and login, a free name, the same limits", async () => {
  const before = await store.loadButtons();
  const clock = before.find((item) => item.name === "Clock 2")!;
  const copy = await store.duplicateButton(clock.id, pro, "sara");
  assert.equal(copy.name, "Clock 2 (copy)");
  assert.notEqual(copy.id, clock.id);
  assert.deepEqual([copy.devices, copy.commands], [clock.devices, clock.commands]);
  assert.deepEqual(store.savedLogin(copy), login, "the saved login comes along");
  assert.equal(copy.createdBy, "sara");
  const after = await store.loadButtons();
  assert.equal(
    after[after.findIndex((item) => item.id === clock.id) + 1].id,
    copy.id,
    "placed right after the original",
  );
  assert.equal((await store.duplicateButton(clock.id, pro, "sara")).name, "Clock 2 (copy 2)");

  // A long name stays within 60 characters.
  const { button: long } = await store.saveButton(
    {
      name: "x".repeat(58),
      devices: clock.devices,
      commands: ["show clock"],
      login: { mode: "ask" },
    },
    pro,
    "malik",
  );
  assert.equal((await store.duplicateButton(long.id, pro, "malik")).name.length, 60);

  // An optional note: tidied, limited, kept on a copy, and none when left empty.
  const { button: noted } = await store.saveButton(
    {
      name: "With a note",
      devices: clock.devices,
      commands: ["show clock"],
      note: "\n  Tell the help desk first.   \nOnly after 6 pm.  \n\n",
      login: { mode: "ask" },
    },
    pro,
    "malik",
  );
  assert.equal(noted.note, "Tell the help desk first.\nOnly after 6 pm.");
  assert.equal((await store.duplicateButton(noted.id, pro, "malik")).note, noted.note);
  const cleared = await store.saveButton(
    {
      id: noted.id,
      name: noted.name,
      devices: noted.devices,
      commands: noted.commands,
      note: "  ",
      login: { mode: "ask" },
    },
    pro,
    "malik",
  );
  assert.equal(cleared.button.note, null);
  await assert.rejects(
    store.saveButton(
      {
        name: "Too long",
        devices: clock.devices,
        commands: ["x"],
        note: "n".repeat(501),
        login: { mode: "ask" },
      },
      pro,
      "malik",
    ),
    /500 characters or fewer/,
  );

  // The same limits as making one by hand.
  await assert.rejects(
    store.duplicateButton(clock.id, { ...FREE_LIMITS }, "sara"),
    /up to 10 buttons/,
  );
  const big = after.find((item) => item.name === "Big")!;
  await assert.rejects(
    store.duplicateButton(big.id, { ...pro, buttonDevices: 10 }, "sara"),
    /up to 10 devices per button/,
  );
  // One button per backup job: those can't be copied.
  const job = await store.saveJobButton("job-1", "Back up core", pro, "malik");
  await assert.rejects(
    store.duplicateButton(job.id, pro, "malik"),
    /runs a backup job can't be copied/,
  );
  await store.deleteJobButtons("job-1");
});

test("arranging buttons: saved in the order given, refused when the list is out of date", async () => {
  const before = await store.loadButtons();
  const ids = before.map((item) => item.id);
  const reversed = [...ids].reverse();
  assert.deepEqual(
    (await store.reorderButtons(reversed)).map((item) => item.id),
    reversed,
  );
  assert.deepEqual(
    (await store.loadButtons()).map((item) => item.id),
    reversed,
    "saved for everyone",
  );
  // A page out of date (a button missing, one repeated, an unknown one) changes nothing.
  await assert.rejects(store.reorderButtons(reversed.slice(1)), /changed meanwhile/);
  await assert.rejects(
    store.reorderButtons([reversed[0], ...reversed.slice(0, -1)]),
    /changed meanwhile/,
  );
  await assert.rejects(
    store.reorderButtons([...reversed.slice(0, -1), "00000000-0000-0000-0000-000000000000"]),
    /changed meanwhile/,
  );
  assert.deepEqual(
    (await store.loadButtons()).map((item) => item.id),
    reversed,
  );
  // The license counts in this order: with room for 2, the first two in the new order are usable.
  const two = { ...pro, buttons: 2 };
  const now = await store.loadButtons();
  assert.equal(store.lockReason(now, now[0].id, two), null);
  assert.match(store.lockReason(now, now[2].id, two)!, /limit/);
  await store.reorderButtons(ids);
});

test("running a button: live progress and log, saved in its history, one run at a time, cancel", async () => {
  use(22951);
  const [button] = await store.loadButtons();
  const two = {
    ...button,
    devices: [
      { name: "access-3", ip: "127.0.0.1" },
      { name: "", ip: "nothing-here.invalid" },
    ],
  };
  const { run, done } = startRun(two, login, "malik");
  assert.throws(() => startRun(two, login, "malik"), /already running/);
  await done;
  const finished = liveRun(run.id)!;
  assert.equal(finished.state, "done");
  assert.equal(finished.ok, 1);
  assert.deepEqual(
    finished.results.map((item) => item.ok),
    [true, false],
  );
  assert.match(finished.results[0].output, /access-3#show clock/);
  assert.match(finished.results[1].error!, /could not be found|did not answer/);
  const texts = finished.log.map((line) => `${line.device ?? "-"} ${line.text}`);
  assert.ok(texts.includes("access-3 1/1  show clock"), texts.join("\n"));
  assert.match(texts.at(-1)!, /Finished: 1 done, 1 failed/);

  const history = await store.loadRuns(button.id);
  assert.equal(history.at(-1)!.id, run.id);
  assert.equal((await store.publicButton(button)).lastRun?.ok, 1);

  const slow = startRun(
    {
      ...two,
      devices: [
        { name: "a", ip: "127.0.0.1" },
        { name: "b", ip: "127.0.0.1" },
      ],
    },
    login,
    "malik",
  );
  assert.equal(cancelRun(slow.run.id), true);
  await slow.done;
  assert.equal(liveRun(slow.run.id)!.state, "cancelled");
});

test("error lines a device prints are flagged, across common CLIs", async () => {
  const { problemLines } = await import("./shell.server.ts");
  const output = [
    "access-3#conf t",
    "                ^",
    "% Invalid input detected at '^' marker.",
    "access-3#show ip int br",
    "Interface   IP-Address  OK? Method Status   Protocol",
    "Vlan1       10.0.0.1    YES NVRAM  up       up",
    "fw01 # get sytem status",
    "Command fail. Return code -61",
    "user@host:~$ sytemctl restart dhcpd",
    "bash: sytemctl: command not found",
    "% Incomplete command.",
    "ERROR: % Unrecognized command",
    "(wlc) #shw ap",
    "Parse error: unknown command",
    "description error-disabled ports are here",
  ].join("\n");
  assert.deepEqual(problemLines(output), [
    "% Invalid input detected at '^' marker.",
    "Command fail. Return code -61",
    "bash: sytemctl: command not found",
    "% Incomplete command.",
    "ERROR: % Unrecognized command",
    "Parse error: unknown command",
  ]);

  // A run on the pretend switch: "conf t" is not something it knows, so the device is flagged.
  use(22951);
  const [button] = await store.loadButtons();
  const { run, done } = startRun(
    {
      ...button,
      commands: ["conf t", "show clock"],
      devices: [{ name: "access-3", ip: "127.0.0.1" }],
    },
    login,
    "malik",
  );
  await done;
  const finished = liveRun(run.id)!;
  assert.equal(finished.ok, 1, "it still ran");
  assert.equal(finished.flagged, 1);
  assert.deepEqual(finished.results[0].problems, ["% Invalid input detected at '^' marker."]);
  assert.match(finished.log.at(-1)!.text, /1 reported errors/);
});

test.after(() => {
  cisco.close();
  forti.close();
});
