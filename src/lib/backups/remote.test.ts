import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * "Copy to a server" (Config Backups → Backup settings) is gone: Settings → Data storage is the one
 * place backups are sent elsewhere. An old setup is moved there once, and keeps working.
 */
type Fake = { close: () => void; root: string; fingerprint: string };
const { startFakeSftp } = (await import("../../../scripts/fake-sftp.mjs")) as unknown as {
  startFakeSftp: (options: { port: number; root?: string }) => Promise<Fake>;
};
const { startFakeSwitch } = (await import("../../../scripts/fake-switch.mjs")) as unknown as {
  startFakeSwitch: (options: { port: number; host?: string }) => Promise<{ close: () => void }>;
};

const dir = await mkdtemp(path.join(tmpdir(), "remote-move-"));
process.chdir(dir);
const sftp = await startFakeSftp({ port: 22240 });
const sw = await startFakeSwitch({ port: 22941 });
process.env.PORTBEE_SSH_PORT = "22941";

const { seal } = await import("../crypto/secret-box.server.ts");
const { moveRemoteCopyToStorage } = await import("./remote.server.ts");
const { runBackups } = await import("./run.server.ts");
const { DEFAULT_COMMANDS } = await import("./types.ts");
const storage = await import("../storage/settings.server.ts");
const { sendNow } = await import("../storage/sync.server.ts");
const { installLicense, setPublicKeyForTests } = await import("../license/store.server.ts");

test.after(() => {
  sftp.close();
  sw.close();
});

async function proLicense() {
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

/** An old "Copy to a server" setup as it was saved: trusted key, encrypted password. */
async function oldSetup(extra: Record<string, unknown> = {}) {
  await mkdir(path.join(process.cwd(), "data"), { recursive: true });
  const remote = {
    enabled: true,
    protocol: "sftp",
    host: "127.0.0.1",
    port: 22240,
    username: "store",
    auth: "password",
    folder: "/backups/portbee",
    hostKey: sftp.fingerprint,
    password: seal("store-pass"),
    key: null,
    passphrase: null,
    ...extra,
  };
  await writeFile(
    path.join(process.cwd(), "data", "backup-settings.json"),
    JSON.stringify({ keep: 30, remote }),
  );
}

test("an old Copy to a server setup moves to Data storage, trusted, and backups are kept there too", async () => {
  await proLicense();
  await oldSetup();
  const result = await moveRemoteCopyToStorage();
  assert.deepEqual(result, { moved: true, host: "127.0.0.1", backupsOn: true });

  const view = await storage.loadStorage();
  assert.equal(view.target?.kind, "sftp");
  assert.equal(view.target?.host, "127.0.0.1");
  assert.equal(view.target?.port, 22240);
  assert.equal(view.target?.username, "store");
  assert.equal(view.target?.folder, "/backups/portbee");
  assert.equal(
    view.target?.hostKey,
    sftp.fingerprint,
    "the key trusted before is still the one trusted",
  );
  assert.equal(view.verified, true);
  assert.equal(view.secrets.password, true, "the password came along, still encrypted");
  assert.equal(view.backups, "both", "copying was on: every backup is now kept here and there");
  assert.equal(view.backupsPlace, view.places[0].id, "on that storage");
  assert.equal(view.audit, "local", "the audit log is left where it was");

  const settings = JSON.parse(
    await readFile(path.join(dir, "data", "backup-settings.json"), "utf8"),
  );
  assert.equal(settings.remote, undefined, "no second place left to disagree");
  assert.equal(settings.remoteMoved.host, "127.0.0.1", "the old settings are put aside, not lost");
  assert.equal(settings.keep, 30, "the rest of the backup settings are untouched");

  // It really works: a backup goes to the server with the moved password and pinned key.
  const results = await runBackups(
    ["core-1 127.0.0.1"],
    { username: "backup", password: "backup-pass" },
    DEFAULT_COMMANDS,
    30,
    "manual",
    "malik",
  );
  assert.equal(results[0].ok, true, JSON.stringify(results[0]));
  const sent = await sendNow();
  assert.ok(sent.sentBackups > 0, JSON.stringify(sent));
  const runs = await readdir(path.join(sftp.root, "backups/portbee/backups/config"));
  assert.equal(runs.length, 1);

  assert.deepEqual(await moveRemoteCopyToStorage(), { moved: false, why: "nothing" }, "once only");
});

test("storages already set up are never changed: it is added as one more; copying that was off turns nothing on", async () => {
  // A second installation, with its own data folder.
  process.chdir(await mkdtemp(path.join(tmpdir(), "remote-kept-")));
  await mkdir(path.join(process.cwd(), "data"), { recursive: true });
  await storage.writeStored({
    target: {
      ...(await import("../storage/types.ts")).DEFAULT_TARGET,
      kind: "smb",
      sharePath: "/mnt/share",
    },
    verified: true,
    backups: "both",
    audit: "local",
  });
  await oldSetup();
  assert.deepEqual(await moveRemoteCopyToStorage(), {
    moved: true,
    host: "127.0.0.1",
    backupsOn: false,
  });
  const view = await storage.loadStorage();
  assert.deepEqual(
    view.places.map((place) => place.target.kind),
    ["smb", "sftp"],
    "kept, and the old server added after it",
  );
  assert.equal(view.backups, "both");
  assert.equal(
    view.places.find((place) => place.id === view.backupsPlace)?.target.kind,
    "smb",
    "backups stay where they were going",
  );

  // A third: copying was set up but switched off, and the key never trusted.
  process.chdir(await mkdtemp(path.join(tmpdir(), "remote-off-")));
  await oldSetup({ enabled: false, hostKey: null });
  const result = await moveRemoteCopyToStorage();
  assert.deepEqual(result, { moved: true, host: "127.0.0.1", backupsOn: false });
  const off = await storage.loadStorage();
  assert.equal(off.target?.host, "127.0.0.1");
  assert.equal(off.verified, false, "not trusted yet: Test and Save it in Data storage first");
  assert.equal(off.backups, "local");
});
