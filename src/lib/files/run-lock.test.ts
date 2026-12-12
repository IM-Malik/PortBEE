import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { holdRunLock, RUN_LOCK_TIMES } from "./run-lock.server.ts";

test("a run lock: one holder at a time; a long run keeps it; one left over from a crash is taken over (C-4)", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "lock-"));
  const file = path.join(dir, "data", ".schedule.lock");
  const release = await holdRunLock(file);
  assert.ok(release, "the first run gets it");
  assert.equal(await holdRunLock(file), null, "a second run doesn't, however long the first takes");
  await release!();
  await assert.rejects(stat(file), "released: the file is gone");

  // Left over from a crash: not refreshed for longer than the stale time.
  await writeFile(file, String(Date.now() - RUN_LOCK_TIMES.STALE_MS - 1000));
  const takeover = await holdRunLock(file);
  assert.ok(takeover, "a stale lock is taken over");
  assert.ok(Number(await readFile(file, "utf8")) > Date.now() - 5000);
  await takeover!();
  // A lock 3 hours old but refreshed a minute ago (a long backup) is still held.
  await writeFile(file, String(Date.now() - 60_000));
  assert.equal(await holdRunLock(file), null);
});

test("audit retention never rewrites the live log file, so entries written meanwhile stay (C-6)", async () => {
  process.chdir(await mkdtemp(path.join(tmpdir(), "audit-prune-")));
  const { mkdir } = await import("node:fs/promises");
  await mkdir("data");
  const line = (at: string, detail: string) =>
    `${JSON.stringify({ at, user: "owner1", address: null, action: "x", detail })}\n`;
  await writeFile(
    path.join("data", "audit.log"),
    line("2020-01-01T00:00:00.000Z", "old") + line("2026-12-01T00:00:00.000Z", "recent"),
  );
  const { pruneAudit, listFiles } = await import("../audit/log.server.ts");
  assert.equal(await pruneAudit(new Date("2025-01-01"), true), 1, "the dry run counts it");
  assert.equal(await pruneAudit(new Date("2025-01-01")), 1);
  // The live file was set aside first; anything written now goes into a fresh one.
  await writeFile(
    path.join("data", "audit.log"),
    line("2026-12-04T10:00:00.000Z", "written during"),
    { flag: "a" },
  );
  const all = (await Promise.all((await listFiles()).map((file) => readFile(file, "utf8")))).join(
    "",
  );
  assert.doesNotMatch(all, /"old"/);
  assert.match(all, /"recent"/);
  assert.match(all, /"written during"/);
});
