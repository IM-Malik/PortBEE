import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const dir = await mkdtemp(path.join(tmpdir(), "retention-"));
await mkdir(path.join(dir, "data"));
process.chdir(dir);

const { allCopies, newRunFolder, writeCopy } = await import("../backups/copies.server.ts");
const retention = await import("./retention.server.ts");
const periods = (backupDays: number | null, auditDays: number | null) => ({
  backupDays,
  auditDays,
  storageBackupDays: null,
  storageAuditDays: null,
});
const counts = (backups: number, audit: number) => ({
  backups,
  audit,
  storageBackups: 0,
  storageAudit: 0,
});

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

async function copy(ip: string, days: number) {
  const at = ago(days);
  const id = await newRunFolder(at);
  await writeCopy(
    id,
    {
      at: at.toISOString(),
      refreshedAt: null,
      changed: true,
      by: null,
      how: "manual",
      commands: ["sh run"],
      bytes: 4,
      vendor: "cisco",
      hash: String(days),
      name: "sw",
      ip,
    },
    "conf",
  );
}

const entry = (days: number, action: string) =>
  JSON.stringify({ at: ago(days).toISOString(), user: "malik", address: null, action, detail: "" });

test("nothing is deleted until a period is chosen", async () => {
  await copy("10.0.0.1", 400);
  await copy("10.0.0.1", 100);
  await copy("10.0.0.1", 10);
  await copy("10.0.0.2", 500); // its only copy
  await writeFile(
    path.join(dir, "data", "audit-2024-01-01T00-00-00-000Z.log"),
    `${entry(800, "old.a")}\n${entry(700, "old.b")}\n`,
  );
  await writeFile(
    path.join(dir, "data", "audit.log"),
    `${entry(60, "mid")}\nnot json\n${entry(1, "new")}\n`,
  );

  assert.deepEqual(await retention.loadRetention(), { ...periods(null, null), lastRun: null });
  assert.deepEqual(await retention.runRetention(), counts(0, 0));
  assert.equal((await allCopies()).get("10.0.0.1")?.length, 3);
});

test("the periods are checked", async () => {
  await assert.rejects(retention.saveRetention(periods(0, null)), /1 to 3650 days, or forever/);
  await assert.rejects(
    retention.saveRetention(periods(null, 4000)),
    /audit entries for 1 to 3650 days/,
  );
  await assert.rejects(retention.saveRetention(periods(1.5, null)), /1 to 3650/);
});

test("old backups go, but never a device's newest copy; old audit entries and empty files go", async () => {
  // The preview counts without deleting.
  assert.deepEqual(await retention.previewRetention(periods(90, 30)), counts(2, 3));
  assert.equal((await allCopies()).get("10.0.0.1")?.length, 3, "preview deletes nothing");

  const { settings, removed } = await retention.saveRetention(periods(90, 30));
  assert.deepEqual(removed, counts(2, 3));
  assert.deepEqual([settings.backupDays, settings.auditDays], [90, 30]);
  assert.deepEqual(
    settings.lastRun && { backups: settings.lastRun.backups, audit: settings.lastRun.audit },
    { backups: 2, audit: 3 },
  );

  const copies = await allCopies();
  assert.equal(copies.get("10.0.0.1")?.length, 1, "only the 10-day-old copy is left");
  assert.equal(copies.get("10.0.0.2")?.length, 1, "the only copy of a device stays, however old");

  const names = await readdir(path.join(dir, "data"));
  assert.equal(
    names.some((name) => name.startsWith("audit-2024")),
    false,
    "an older log file left empty is removed",
  );
  // The live audit.log is never rewritten (C-6): it was set aside as a dated file and pruned there.
  const logFiles = names.filter((name) => /^audit.*\.log$/.test(name)).sort();
  const left = (
    await Promise.all(logFiles.map((name) => readFile(path.join(dir, "data", name), "utf8")))
  )
    .join("")
    .split("\n")
    .filter(Boolean);
  // The clean-up itself is written to the audit log (in every edition); leave that entry aside.
  const kept = left.filter((line) => !line.includes('"action":"retention.run"'));
  assert.equal(left.length - kept.length, 1, "the clean-up is recorded");
  assert.equal(kept.length, 2);
  assert.equal(kept[0], "not json", "a line with no date is kept");
  assert.equal(JSON.parse(kept[1]).action, "new");

  // Running again finds nothing more; switching back to forever keeps everything left.
  assert.deepEqual(await retention.runRetention(), counts(0, 0));
  assert.deepEqual((await retention.saveRetention(periods(null, null))).removed, counts(0, 0));
});
