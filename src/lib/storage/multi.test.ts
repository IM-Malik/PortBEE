import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/** Several storages: config backups and the audit log each pick one, and each goes only there. */
const dir = await mkdtemp(path.join(tmpdir(), "storage-multi-"));
await mkdir(path.join(dir, "data"));
process.chdir(dir);
const shareA = path.join(dir, "share-a");
const shareB = path.join(dir, "share-b");

const settings = await import("./settings.server.ts");
const { sendNow } = await import("./sync.server.ts");
const copies = await import("../backups/copies.server.ts");
const audit = await import("../audit/log.server.ts");
const { DEFAULT_TARGET } = await import("./types.ts");
const { installLicense, setPublicKeyForTests } = await import("../license/store.server.ts");

async function license() {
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
    [
      script,
      "issue",
      "--keys",
      keys,
      "--customer",
      "T",
      "--plan",
      "pro",
      "--expires",
      "2099-01-01",
    ],
    { encoding: "utf8" },
  );
  await installLicense(out.split("\n").find((line) => line.startsWith("PB1."))!);
}

const share = (sharePath: string, label: string) => ({
  ...DEFAULT_TARGET,
  kind: "smb" as const,
  sharePath,
  label,
});
async function backup(ip: string, name: string) {
  const at = new Date();
  const id = await copies.newRunFolder(at);
  await copies.writeCopy(
    id,
    {
      at: at.toISOString(),
      refreshedAt: null,
      changed: true,
      by: "malik",
      how: "manual",
      commands: ["sh run"],
      bytes: 4,
      vendor: "cisco",
      hash: at.toISOString(),
      name,
      ip,
    },
    `hostname ${name}`,
  );
}
const has = (root: string, folder: string) => {
  const full = path.join(root, folder);
  if (!existsSync(full)) return 0;
  let count = 0;
  const walk = (dirPath: string) => {
    for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(dirPath, entry.name));
      else count++;
    }
  };
  walk(full);
  return count;
};

test("two storages: backups on one, the audit log on the other, each only where it was told", async () => {
  await license();
  const a = await settings.saveStorage(share(shareA, "NAS"), {}, null, null);
  const b = await settings.saveStorage(share(shareB, "Archive"), {}, null, null);
  assert.notEqual(a.placeId, b.placeId);
  assert.equal(b.view.places.length, 2);
  assert.ok(b.view.places.every((place) => place.verified));

  // With two saved, "which one" must be said.
  await assert.rejects(settings.setMode("backups", "both"), /Choose the storage to keep it on/);
  await settings.setMode("backups", "both", a.placeId);
  await settings.setMode("audit", "both", b.placeId);
  const view = await settings.loadStorage();
  assert.equal(view.backupsPlace, a.placeId);
  assert.equal(view.auditPlace, b.placeId);

  await backup("10.0.0.1", "core-1");
  await audit.audit("user.add", "sara", { user: "malik", address: null });
  const sent = await sendNow();
  assert.equal(sent.lastOk, true, String(sent.lastError));
  assert.ok(has(shareA, "backups") > 0, "backups went to A");
  assert.equal(has(shareA, "audit"), 0, "the audit log did not");
  assert.ok(has(shareB, "audit") > 0, "the audit log went to B");
  assert.equal(has(shareB, "backups"), 0, "backups did not");

  // In use: neither can be removed until something else is chosen.
  await assert.rejects(
    settings.removeStorage(a.placeId),
    /Config Backups are copied to this storage/,
  );
  await assert.rejects(
    settings.removeStorage(b.placeId),
    /The audit log is copied to this storage/,
  );
});

test("moving a kind to another storage: allowed with a copy, not while its data lives only on the old one", async () => {
  const view = await settings.loadStorage();
  const [a, b] = [view.places[0].id, view.places[1].id];

  // Local + Remote: just point it elsewhere; the new storage gets everything it lacks.
  await settings.setMode("backups", "both", b);
  await sendNow();
  assert.ok(has(shareB, "backups") > 0, "backups now on B too");
  // The audit log on a new storage starts from the beginning there.
  await settings.setMode("audit", "both", a);
  await sendNow();
  assert.ok(has(shareA, "audit") > 0, "the whole audit log went to A");

  // Remote on B: the data lives only there, so B can't be swapped for A until it is brought back.
  await settings.setMode("backups", "remote", b);
  await sendNow();
  await assert.rejects(
    settings.setMode("backups", "both", a),
    /kept on Archive only. Choose Local only first/,
  );
  await assert.rejects(settings.setMode("backups", "remote", a), /Choose Local only first/);
  await settings.setMode("backups", "local");
  const bringing = await settings.readStored();
  assert.equal(bringing.pull?.backups, true);
  assert.equal(bringing.backupsPlace, b, "still pointed at B while bringing back");
  await assert.rejects(
    settings.setMode("backups", "both", a),
    /Choose Local only first/,
    "not until it is back",
  );
  await sendNow();
  assert.equal((await settings.readStored()).pull?.backups, false, "back here");
  await settings.setMode("backups", "both", a);
  assert.equal((await settings.loadStorage()).backupsPlace, a);
});

test("a storage nothing uses can be removed; whatever pointed at it forgets it", async () => {
  await settings.setMode("audit", "local");
  const view = await settings.loadStorage();
  const b = view.places.find((place) => place.target.label === "Archive")!.id;
  const after = await settings.removeStorage(b);
  assert.deepEqual(
    after.places.map((place) => place.target.label),
    ["NAS"],
  );
  assert.equal(after.backupsPlace, after.places[0].id, "backups still on NAS");

  // A storage that fails its test can't be chosen.
  // A folder under a plain file can never be made, whoever runs the test.
  await writeFile(path.join(dir, "a-file"), "x");
  const broken = await settings.saveStorage(
    share(path.join(dir, "a-file", "inside"), "Broken"),
    {},
    null,
    null,
  );
  assert.equal(broken.view.places.find((place) => place.id === broken.placeId)?.verified, false);
  await assert.rejects(settings.setMode("audit", "both", broken.placeId), /hasn't passed its test/);
});

test("older settings with one storage read as a list of one, used by both kinds", async () => {
  process.chdir(await mkdtemp(path.join(tmpdir(), "storage-old-")));
  await mkdir(path.join(process.cwd(), "data"));
  await writeFile(
    path.join(process.cwd(), "data", "storage.json"),
    JSON.stringify({
      target: share(shareA, "Old"),
      secrets: {},
      verified: true,
      backups: "both",
      audit: "remote",
    }),
  );
  const view = await settings.loadStorage();
  assert.equal(view.places.length, 1);
  assert.equal(view.places[0].target.label, "Old");
  assert.equal(view.backupsPlace, view.places[0].id);
  assert.equal(view.auditPlace, view.places[0].id);
  assert.equal(view.backups, "both");
  assert.equal(view.audit, "remote");
});
