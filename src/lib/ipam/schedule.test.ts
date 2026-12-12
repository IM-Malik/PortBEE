import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { IpamNet } from "./types.ts";

const dir = await mkdtemp(path.join(tmpdir(), "ipam-schedule-"));
await mkdir(path.join(dir, "data"));
process.chdir(dir);

const { lastScanSlot, nextScanSlot, scanIsDue, describeEvery } = await import("./schedule-time.ts");
const schedules = await import("./schedule.server.ts");
const { loadNets, saveNets } = await import("./store.server.ts");

const net = (id: string, cidr: string, parentId: string | null = null): IpamNet => ({
  id,
  cidr,
  name: id,
  vlan: "",
  parentId,
  scannedAt: null,
  hosts: [],
});

await saveNets([
  net("core", "10.0.0.0/24"),
  net("floor", "10.1.0.0/23"),
  net("big", "10.8.0.0/16"),
  net("site", "10.2.0.0/22"),
  net("site-a", "10.2.0.0/24", "site"),
]);

// A scanner that only records what it was asked to scan.
const scanned: string[] = [];
const fake = async (id: string) => {
  if (id === "floor") throw new Error("ping failed");
  scanned.push(id);
  const row = (await loadNets()).find((item) => item.id === id)!;
  return {
    ...row,
    hosts: [{ ip: "10.0.0.1", status: "up" as const, hostname: null, mac: null, seenAt: "" }],
  };
};

const local = (text: string) => new Date(text);

test("when runs fall: every N hours from midnight, daily, weekly", () => {
  const every4 = { kind: "hours" as const, hours: 4 as const, minute: 15 };
  assert.deepEqual(
    lastScanSlot(every4, local("2026-11-10T10:20:00")),
    local("2026-11-10T08:15:00"),
  );
  assert.deepEqual(
    lastScanSlot(every4, local("2026-11-10T08:10:00")),
    local("2026-11-10T04:15:00"),
  );
  assert.deepEqual(
    nextScanSlot(every4, local("2026-11-10T10:20:00")),
    local("2026-11-10T12:15:00"),
  );
  assert.deepEqual(
    lastScanSlot(every4, local("2026-11-10T00:05:00")),
    local("2026-11-09T20:15:00"),
    "back across midnight",
  );

  const daily = { kind: "daily" as const, time: "02:00" };
  assert.deepEqual(lastScanSlot(daily, local("2026-11-10T01:00:00")), local("2026-11-09T02:00:00"));
  assert.deepEqual(nextScanSlot(daily, local("2026-11-10T03:00:00")), local("2026-11-11T02:00:00"));

  // 2026-11-10 is a Tuesday; Monday 06:30 weekly.
  const weekly = { kind: "weekly" as const, weekday: 1, time: "06:30" };
  assert.deepEqual(
    lastScanSlot(weekly, local("2026-11-10T12:00:00")),
    local("2026-11-09T06:30:00"),
  );
  assert.deepEqual(
    nextScanSlot(weekly, local("2026-11-10T12:00:00")),
    local("2026-11-16T06:30:00"),
  );

  assert.equal(scanIsDue(daily, true, "2026-11-09T01:00:00", local("2026-11-10T03:00:00")), true);
  assert.equal(
    scanIsDue(
      daily,
      true,
      local("2026-11-10T02:30:00").toISOString(),
      local("2026-11-10T03:00:00"),
    ),
    false,
  );
  assert.equal(scanIsDue(daily, false, null, local("2026-11-10T03:00:00")), false, "off means off");

  assert.equal(describeEvery(every4), "Every 4 hours, at :15");
  assert.equal(describeEvery({ kind: "hours", hours: 1, minute: 0 }), "Every hour, at :00");
  assert.equal(describeEvery(weekly), "Every Monday at 06:30");
});

test("a schedule needs a name, subnets that can be scanned, and a valid time", async () => {
  const daily = { kind: "daily" as const, time: "02:00" };
  const base = { name: "Core", subnetIds: ["core"], every: daily, enabled: true };
  await assert.rejects(
    schedules.saveSchedule({ ...base, name: " " }, "malik"),
    /Give the schedule a name/,
  );
  await assert.rejects(
    schedules.saveSchedule({ ...base, subnetIds: [] }, "malik"),
    /at least one subnet/,
  );
  await assert.rejects(
    schedules.saveSchedule({ ...base, subnetIds: ["nope"] }, "malik"),
    /no longer exists/,
  );
  await assert.rejects(
    schedules.saveSchedule({ ...base, subnetIds: ["big"] }, "malik"),
    /10\.8\.0\.0\/16 can't be scanned/,
  );
  await assert.rejects(
    schedules.saveSchedule({ ...base, subnetIds: ["site"] }, "malik"),
    /smaller subnets under it/,
  );
  await assert.rejects(
    schedules.saveSchedule({ ...base, every: { kind: "daily", time: "25:00" } }, "malik"),
    /Pick a time/,
  );
  await assert.rejects(
    schedules.saveSchedule(
      { ...base, every: { kind: "hours", hours: 5 as 4, minute: 0 } },
      "malik",
    ),
    /Every 1, 2, 3, 4, 6, 8, 12 hours/,
  );

  const made = await schedules.saveSchedule(
    { ...base, subnetIds: ["core", "site-a", "core"] },
    "malik",
  );
  assert.deepEqual(made.subnetIds, ["core", "site-a"], "duplicates dropped");
  assert.ok(
    made.lastScheduledRun && Date.now() - Date.parse(made.lastScheduledRun) < 60_000,
    "counting starts now",
  );
  assert.equal(
    await schedules.scanTick(new Date(), fake),
    "idle",
    "no run for a slot already past",
  );
  await assert.rejects(
    schedules.saveSchedule({ ...base, name: "CORE" }, "malik"),
    /already a schedule called/,
  );
});

test("the timer scans due schedules' subnets in turn; failures and deleted subnets are reported", async () => {
  const daily = { kind: "daily" as const, time: "02:00" };
  const office = await schedules.saveSchedule(
    { name: "Office", subnetIds: ["floor", "site-a", "core"], every: daily, enabled: true },
    "malik",
  );
  // Delete one of its subnets after the schedule was made.
  await saveNets((await loadNets()).filter((row) => row.id !== "site-a"));

  await schedules.markScheduled(office.id, new Date(Date.now() - 2 * 86_400_000).toISOString());
  scanned.length = 0;
  assert.equal(await schedules.scanTick(new Date(), fake), "ran");
  assert.deepEqual(scanned, ["core"], "only Office was due; floor failed and site-a is gone");
  const after = (await schedules.loadSchedules()).find((row) => row.id === office.id)!;
  assert.equal(after.lastRun?.scanned, 1);
  assert.equal(after.lastRun?.up, 1);
  assert.equal(after.lastRun?.missing, 1);
  assert.deepEqual(after.lastRun?.failed, [{ cidr: "10.1.0.0/23", error: "ping failed" }]);
  assert.equal(after.lastRun?.how, "scheduled");
  assert.equal(await schedules.scanTick(new Date(), fake), "idle", "not again until the next slot");

  // Off means off; switching on starts counting from now.
  await schedules.setScheduleEnabled(office.id, false);
  await schedules.markScheduled(office.id, new Date(Date.now() - 2 * 86_400_000).toISOString());
  assert.equal(await schedules.scanTick(new Date(), fake), "idle");
  const on = await schedules.setScheduleEnabled(office.id, true);
  assert.ok(Date.now() - Date.parse(on.lastScheduledRun!) < 60_000);

  // Run now works whatever the schedule, and is marked as such.
  const result = await schedules.runSchedule(on, "manual", fake);
  assert.equal(result.how, "manual");
  assert.equal((await schedules.deleteSchedule(office.id)).name, "Office");
  assert.equal(
    (await schedules.loadSchedules()).some((row) => row.id === office.id),
    false,
  );
});

test("subnets a schedule may choose: no children, small enough to ping", async () => {
  await saveNets([net("a", "10.9.0.0/24"), net("b", "10.9.0.0/25", "a"), net("c", "10.0.0.0/8")]);
  assert.deepEqual(
    schedules.scannable(await loadNets()).map((row) => row.id),
    ["b"],
  );
});
