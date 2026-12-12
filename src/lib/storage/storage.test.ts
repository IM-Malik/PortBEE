import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const dir = await mkdtemp(path.join(tmpdir(), "storage-"));
await mkdir(path.join(dir, "data"));
process.chdir(dir);
const shareA = path.join(dir, "share-a");
const shareB = path.join(dir, "share-b");

const { startFakeSftp } = (await import("../../../scripts/fake-sftp.mjs")) as unknown as {
  startFakeSftp: (o: { port: number }) => Promise<{ close: () => void; root: string }>;
};
const settings = await import("./settings.server.ts");
const { sendNow, chunkKey } = await import("./sync.server.ts");
const files = await import("./files.server.ts");
const copies = await import("../backups/copies.server.ts");
const store = await import("../backups/store.server.ts");
const audit = await import("../audit/log.server.ts");
const retention = await import("../retention/retention.server.ts");
const { DEFAULT_TARGET } = await import("./types.ts");
const { installLicense, removeLicense, setPublicKeyForTests } =
  await import("../license/store.server.ts");

async function license(plan: "pro") {
  const keys = await mkdtemp(path.join(tmpdir(), "keys-"));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  await writeFile(
    path.join(keys, "private.pem"),
    privateKey.export({ type: "pkcs8", format: "pem" }),
  );
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
  await writeFile(path.join(keys, "public.pem"), pem);
  setPublicKeyForTests(pem);
  const script = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../scripts/license/license.mjs",
  );
  const out = execFileSync(
    process.execPath,
    [script, "issue", "--keys", keys, "--customer", "T", "--plan", plan, "--expires", "2099-01-01"],
    { encoding: "utf8" },
  );
  await installLicense(out.split("\n").find((line) => line.startsWith("PB1."))!);
}

const share = (sharePath: string) => ({ ...DEFAULT_TARGET, kind: "smb" as const, sharePath });
const meta = (ip: string, name: string, at: Date) => ({
  at: at.toISOString(),
  refreshedAt: null,
  changed: true,
  by: "malik",
  how: "manual" as const,
  commands: ["sh run"],
  bytes: 4,
  vendor: "cisco" as const,
  hash: at.toISOString(),
  name,
  ip,
});
async function backup(ip: string, name: string, daysAgo = 0, text = `hostname ${name}`) {
  const at = new Date(Date.now() - daysAgo * 86_400_000);
  const id = await copies.newRunFolder(at);
  await copies.writeCopy(id, meta(ip, name, at), text);
  return id;
}
const onShare = (root: string, sub = "") => {
  const out: string[] = [];
  const walk = (rel: string) => {
    const full = path.join(root, rel);
    if (!existsSync(full)) return;
    for (const entry of readdirSync(full, { withFileTypes: true })) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(child);
      else out.push(child);
    }
  };
  walk(sub);
  return out.sort();
};
const localCopies = () => onShare(path.join(dir, "data", "backups"), "config");

test("storage needs a license and a place that passes its test", async () => {
  await assert.rejects(settings.setMode("backups", "both"), /Add a storage first/);
  const saved = await settings.saveStorage(share(shareA), {}, null);
  assert.equal(saved.view.verified, true, JSON.stringify(saved.steps));
  await assert.rejects(settings.setMode("backups", "both"), /needs PortBee Pro or Enterprise/);
  await license("pro");
  await assert.rejects(settings.saveStorage(share("relative/path"), {}, null), /full path/);
});

test("backups on this server and storage: sent, trimmed here only, deleted by hand everywhere", async () => {
  await settings.setMode("backups", "both");
  const first = await backup("10.0.0.1", "core-1", 2);
  await backup("10.0.0.1", "core-1", 1);
  await backup("10.0.0.2", "edge", 1);
  const sent = await sendNow();
  assert.equal(sent.lastOk, true, sent.lastError ?? "");
  assert.equal(sent.sentBackups, 3);
  assert.equal(onShare(shareA, "backups/config").filter((key) => key.endsWith(".txt")).length, 3);
  assert.equal(
    onShare(shareA, "backups/config").filter((key) => key.includes("/.meta/")).length,
    3,
    "details go too",
  );
  assert.equal((await sendNow()).sentBackups, 0, "nothing twice");

  // The copies-per-device limit trims here; storage keeps its own history.
  await copies.deleteCopy("10.0.0.1", first, "browsing");
  assert.equal((await copies.allCopies()).get("10.0.0.1")?.length, 1);
  assert.ok(
    onShare(shareA, "backups/config").some((key) => key.includes(`/${first}/`)),
    "storage keeps it",
  );
  // Deleting by hand removes it from both.
  const [latest] = await store.versions("10.0.0.2");
  await store.deleteVersion("10.0.0.2", latest.id);
  assert.equal(
    onShare(shareA, "backups/config").some((key) => key.includes("10.0.0.2")),
    false,
  );
});

test("backups on storage only: moved there, browsed from there, new ones wait here until sent", async () => {
  await settings.setMode("backups", "remote");
  await sendNow();
  assert.deepEqual(localCopies(), [], "nothing left here");
  const versions = await store.versions("10.0.0.1");
  assert.equal(versions.length, 2, "browsed from storage, which kept the copy trimmed here");
  assert.equal(await store.readVersion("10.0.0.1", versions[0].id), "hostname core-1");
  assert.equal(
    (await store.overview()).length,
    0,
    "overview lists devices from the device list only (none here)",
  );

  const waiting = await backup("10.0.0.3", "access", 0, "hostname waiting");
  files.forgetListing();
  assert.equal(
    await store.readVersion("10.0.0.3", waiting),
    "hostname waiting",
    "readable while waiting here",
  );
  const state = await sendNow();
  assert.equal(state.sentBackups, 1);
  assert.equal(state.pendingBackups, 0);
  assert.deepEqual(localCopies(), []);
  files.forgetListing();
  assert.equal(
    await store.readVersion("10.0.0.3", waiting),
    "hostname waiting",
    "now read from storage",
  );

  // This server's period never removes what waits to be sent.
  await backup("10.0.0.4", "old", 400);
  await backup("10.0.0.4", "old", 300);
  const pending = localCopies().length;
  await retention.saveRetention({
    backupDays: 30,
    auditDays: null,
    storageBackupDays: null,
    storageAuditDays: null,
  });
  assert.equal(localCopies().length, pending);
  await sendNow();

  // The place can't change while data lives only there.
  await assert.rejects(
    settings.saveStorage(share(shareB), {}, null),
    /Choose Local only for them first/,
  );
  await assert.doesNotReject(
    settings.saveStorage(share(shareA), {}, null),
    "the same place with new details is fine",
  );
});

test("storage periods: old copies there go, never a device's newest", async () => {
  const before = onShare(shareA, "backups/config").filter(
    (key) => key.endsWith(".txt") && key.includes("10.0.0.4"),
  );
  assert.equal(before.length, 2);
  const preview = await retention.previewRetention({
    backupDays: null,
    auditDays: null,
    storageBackupDays: 100,
    storageAuditDays: null,
  });
  assert.equal(preview.storageBackups, 1, "of the two old copies, the newest stays");
  const { removed } = await retention.saveRetention({
    backupDays: null,
    auditDays: null,
    storageBackupDays: 100,
    storageAuditDays: null,
  });
  assert.equal(removed.storageBackups, 1);
  assert.equal(
    onShare(shareA, "backups/config").filter(
      (key) => key.endsWith(".txt") && key.includes("10.0.0.4"),
    ).length,
    1,
  );
  await retention.saveRetention({
    backupDays: null,
    auditDays: null,
    storageBackupDays: null,
    storageAuditDays: null,
  });
});

test("leaving storage only brings the backups back; then the place may change", async () => {
  const there = onShare(shareA, "backups/config").filter((key) => key.endsWith(".txt")).length;
  await settings.setMode("backups", "local");
  await assert.rejects(
    settings.saveStorage(share(shareB), {}, null),
    /Choose Local only for them first/,
    "not until it is back",
  );
  await sendNow();
  assert.equal(localCopies().filter((key) => key.endsWith(".txt")).length, there, "all back here");
  assert.equal((await settings.readStored()).pull?.backups, false);
  assert.equal(
    await store.readVersion("10.0.0.3", (await store.versions("10.0.0.3"))[0].id),
    "hostname waiting",
  );
});

test("audit log: sent in chunks without repeats, read from storage, brought back", async () => {
  for (let i = 0; i < 5; i++)
    await audit.audit("test.one", `entry ${i}`, { user: "malik", address: null });
  await settings.setMode("audit", "both");
  let state = await sendNow();
  assert.equal(state.lastOk, true, state.lastError ?? "");
  const firstSent = state.sentAudit;
  assert.ok(firstSent >= 5);
  assert.equal((await sendNow()).sentAudit, 0, "nothing twice");
  await audit.audit("test.two", "after", { user: "malik", address: null });
  assert.equal((await sendNow()).sentAudit, 1, "only the new one");

  await settings.setMode("audit", "remote");
  state = await sendNow();
  assert.equal(state.pendingAudit, 0);
  assert.deepEqual(
    readdirSync(path.join(dir, "data")).filter(
      (name) => /^audit.*\.log$/.test(name) && name !== "audit.log",
    ),
    [],
    "files moved to storage",
  );
  const { entries } = await audit.readAudit("", 1000);
  assert.equal(
    entries.filter((entry) => entry.action === "test.one").length,
    5,
    "read from storage, no repeats",
  );
  assert.ok(
    entries.findIndex((entry) => entry.action === "test.two") <
      entries.findIndex((entry) => entry.action === "test.one"),
    "newest first",
  );
  const csv = await audit.auditCsv();
  assert.equal(csv.split("\n").filter((line) => line.includes("test.one")).length, 5);

  await settings.setMode("audit", "local");
  await sendNow();
  const back = await audit.readAudit("", 1000);
  assert.equal(
    back.entries.filter((entry) => entry.action === "test.one").length,
    5,
    "back here, no repeats",
  );
});

test("audit chunks on storage past their period go", async () => {
  await settings.setMode("audit", "both");
  const old = new Date(Date.now() - 500 * 86_400_000).toISOString();
  const backend = await files.storageFor("audit");
  await backend!.put(
    chunkKey(old, old),
    Buffer.from(
      `${JSON.stringify({ at: old, user: "x", address: null, action: "old", detail: "" })}\n`,
    ),
  );
  const { removed } = await retention.saveRetention({
    backupDays: null,
    auditDays: null,
    storageBackupDays: null,
    storageAuditDays: 365,
  });
  assert.equal(removed.storageAudit, 1);
  await retention.saveRetention({
    backupDays: null,
    auditDays: null,
    storageBackupDays: null,
    storageAuditDays: null,
  });
  await settings.setMode("audit", "local");
});

test("without a license nothing new is sent, and what is on storage stays readable", async () => {
  await settings.setMode("backups", "remote");
  await sendNow();
  await removeLicense();
  const id = await backup("10.0.0.5", "late", 0);
  const state = await sendNow();
  assert.equal(state.sentBackups, 0);
  assert.equal(state.pendingBackups, 1, "it waits here");
  files.forgetListing();
  assert.ok(
    (await copies.allCopies()).get("10.0.0.1")?.length,
    "older copies still read from storage",
  );
  assert.equal(await copies.readCopy("10.0.0.5", id), "hostname late");
  await license("pro");
  assert.equal((await sendNow()).sentBackups, 1);
  await settings.setMode("backups", "local");
  await sendNow();
});

test("an SFTP server as storage: its key is trusted at save, and a changed key is refused", async (t) => {
  const fake = await startFakeSftp({ port: 22811 });
  t.after(() => fake.close());
  const sftp = {
    ...DEFAULT_TARGET,
    kind: "sftp" as const,
    host: "127.0.0.1",
    port: 22811,
    username: "store",
    folder: "/srv/pc",
  };
  const tested = await settings.testStorage(sftp, { password: "store-pass" });
  assert.equal(tested.ok, true, JSON.stringify(tested.steps));
  assert.ok(tested.hostKey);
  await assert.rejects(
    settings.saveStorage(sftp, { password: "store-pass" }, null),
    /Press Test first/,
  );
  const saved = await settings.saveStorage(sftp, { password: "store-pass" }, tested.hostKey);
  assert.equal(saved.view.verified, true);
  assert.equal(saved.view.secrets.password, true);
  assert.equal(
    JSON.stringify(saved.view).includes("store-pass"),
    false,
    "the password never leaves the server",
  );
  await settings.setMode("backups", "both");
  await backup("10.0.0.9", "sftp-dev", 0);
  assert.equal((await sendNow()).lastOk, true);
  assert.ok(
    onShare(path.join(fake.root, "srv/pc"), "backups/config").some((key) =>
      key.includes("10.0.0.9"),
    ),
  );

  const wrongKey = await settings.saveStorage(
    sftp,
    { password: "store-pass" },
    "SHA256:not-the-key",
  );
  assert.equal(wrongKey.view.verified, false, "a different key is refused");
  assert.match(wrongKey.steps.map((step) => step.text).join(" "), /key changed/);
  assert.equal((await sendNow()).sentBackups, 0, "nothing is sent until it passes again");

  // With data only on storage, failing settings are not saved: the working ones stay.
  const good = await settings.saveStorage(sftp, { password: "store-pass" }, tested.hostKey);
  assert.equal(good.view.verified, true);
  await settings.setMode("backups", "remote");
  const typo = await settings.saveStorage(sftp, { password: "wrong" }, tested.hostKey);
  assert.match(typo.steps.at(-1)!.text, /Not saved/);
  assert.equal((await settings.loadStorage()).verified, true, "the working settings are kept");
  await settings.setMode("backups", "local");
  await sendNow();
});

test.after(async () => {
  files.resetStorage();
  await removeLicense();
  setPublicKeyForTests("");
});

test("storage gone while bringing data back: Stop and skip unsticks it", async () => {
  const { rm, mkdir: makeDir } = await import("node:fs/promises");
  // Backups kept on storage only, on a share that is then deleted.
  const gone = path.join(dir, "share-gone");
  await makeDir(gone, { recursive: true });
  for (const what of ["backups", "audit"] as const) await settings.setMode(what, "local");
  await sendNow();
  await settings.saveStorage(share(gone), {}, null);
  await settings.setMode("backups", "remote");
  await backup("10.0.0.9", "edge-9");
  await sendNow();
  // The storage is deleted: reading it now fails, as with a deleted bucket.
  await rm(gone, { recursive: true, force: true });
  await writeFile(gone, "not a folder any more");
  await settings.setMode("backups", "local");
  await sendNow();
  assert.equal((await settings.readStored()).pull?.backups, true, "still waiting on the storage");
  await assert.rejects(
    settings.saveStorage(share(path.join(dir, "share-new")), {}, null),
    /Choose Local only for them first/,
    "stuck: the place can't change",
  );
  await assert.rejects(
    settings.removeStorage(),
    /kept on this storage only/,
    "and can't be removed",
  );

  await settings.skipBringingBack("backups");
  assert.equal((await settings.readStored()).pull?.backups, false);
  const elsewhere = path.join(dir, "share-new");
  await makeDir(elsewhere, { recursive: true });
  const moved = await settings.saveStorage(share(elsewhere), {}, null);
  assert.equal(moved.view.target?.sharePath, elsewhere, "the place can change again");
  await settings.skipBringingBack("backups"); // nothing to skip: no error
});
