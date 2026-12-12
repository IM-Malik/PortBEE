/**
 * The README's Data storage checklist, run against real S3 and Azure storage (or stand-ins). Skipped
 * unless the endpoints are given, so `npm test` never needs the internet:
 *
 *   S3:     PORTBEE_LIVE_S3_BUCKET, PORTBEE_LIVE_S3_KEY_ID, PORTBEE_LIVE_S3_SECRET,
 *           and PORTBEE_LIVE_S3_REGION (default us-east-1), PORTBEE_LIVE_S3_ENDPOINT (empty: AWS),
 *           PORTBEE_LIVE_S3_PATH_STYLE=1 for MinIO, Wasabi, a NAS and most other S3-compatible services.
 *   Azure:  PORTBEE_LIVE_AZURE_ACCOUNT, PORTBEE_LIVE_AZURE_CONTAINER, and PORTBEE_LIVE_AZURE_KEY or
 *           PORTBEE_LIVE_AZURE_SAS, and PORTBEE_LIVE_AZURE_ENDPOINT (empty: Azure itself).
 *
 *   node --experimental-strip-types --test src/lib/storage/live.test.ts
 *
 * Everything is written under a folder of its own (portbee-live-<time>/) and deleted at the end.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const env = process.env;
const s3 = env.PORTBEE_LIVE_S3_BUCKET && env.PORTBEE_LIVE_S3_KEY_ID && env.PORTBEE_LIVE_S3_SECRET;
const azure =
  env.PORTBEE_LIVE_AZURE_ACCOUNT &&
  env.PORTBEE_LIVE_AZURE_CONTAINER &&
  (env.PORTBEE_LIVE_AZURE_KEY || env.PORTBEE_LIVE_AZURE_SAS);

const dir = await mkdtemp(path.join(tmpdir(), "storage-live-"));
await mkdir(path.join(dir, "data"));
process.chdir(dir);
const folder = `portbee-live-${Date.now()}/`;

const settings = await import("./settings.server.ts");
const { sendNow } = await import("./sync.server.ts");
const files = await import("./files.server.ts");
const copies = await import("../backups/copies.server.ts");
const store = await import("../backups/store.server.ts");
const audit = await import("../audit/log.server.ts");
const retention = await import("../retention/retention.server.ts");
const { DEFAULT_TARGET } = await import("./types.ts");
const { installLicense, setPublicKeyForTests } = await import("../license/store.server.ts");

// Storage needs Pro or Enterprise: a test license, made with a key pair of its own.
{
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

const s3Target = () => ({
  ...DEFAULT_TARGET,
  kind: "s3" as const,
  label: "S3",
  endpoint: env.PORTBEE_LIVE_S3_ENDPOINT ?? "",
  region: env.PORTBEE_LIVE_S3_REGION ?? "us-east-1",
  bucket: env.PORTBEE_LIVE_S3_BUCKET!,
  pathStyle: env.PORTBEE_LIVE_S3_PATH_STYLE === "1",
  accessKeyId: env.PORTBEE_LIVE_S3_KEY_ID!,
  prefix: `${folder}s3/`,
});
const azureTarget = () => ({
  ...DEFAULT_TARGET,
  kind: "azure" as const,
  label: "Azure",
  account: env.PORTBEE_LIVE_AZURE_ACCOUNT!,
  container: env.PORTBEE_LIVE_AZURE_CONTAINER!,
  azureAuth: env.PORTBEE_LIVE_AZURE_SAS ? ("sas" as const) : ("key" as const),
  azureEndpoint: env.PORTBEE_LIVE_AZURE_ENDPOINT ?? "",
  prefix: `${folder}azure/`,
});
const s3Secrets = () => ({ secretAccessKey: env.PORTBEE_LIVE_S3_SECRET! });
const azureSecrets = (): Record<string, string> =>
  env.PORTBEE_LIVE_AZURE_SAS
    ? { sasToken: env.PORTBEE_LIVE_AZURE_SAS }
    : { accountKey: env.PORTBEE_LIVE_AZURE_KEY! };

const meta = (ip: string, name: string, at: Date) => ({
  at: at.toISOString(),
  refreshedAt: null,
  changed: true,
  by: "owner",
  how: "manual" as const,
  commands: ["sh run"],
  bytes: 4,
  vendor: "cisco" as const,
  hash: at.toISOString(),
  name,
  ip,
});
async function backup(ip: string, name: string, daysAgo: number, text: string) {
  const at = new Date(Date.now() - daysAgo * 86_400_000);
  const id = await copies.newRunFolder(at);
  await copies.writeCopy(id, meta(ip, name, at), text);
  return id;
}
const localCopies = () => {
  const root = path.join(dir, "data", "backups", "config");
  const out: string[] = [];
  const walk = (rel: string) => {
    const full = path.join(root, rel);
    if (!existsSync(full)) return;
    for (const entry of readdirSync(full, { withFileTypes: true })) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(child);
      else if (child.endsWith(".txt")) out.push(child);
    }
  };
  walk("");
  return out;
};
/** What is on a storage under a folder (e.g. "backups/config"). */
async function there(placeId: string, sub: string) {
  const backend = await settings.savedBackend(placeId);
  return backend ? backend.list(sub) : [];
}
async function cleanUp(placeId: string) {
  const backend = await settings.savedBackend(placeId);
  if (!backend) return;
  for (const key of [...(await backend.list("backups")), ...(await backend.list("audit"))])
    await backend.remove(key);
}

/** The checklist for one storage: test and save, then each way of keeping data, then retention. */
async function walkthrough(
  target: ReturnType<typeof s3Target> | ReturnType<typeof azureTarget>,
  secrets: Record<string, string>,
) {
  // Test and save.
  const saved = await settings.saveStorage(target, secrets, null, null);
  assert.equal(
    saved.view.places.find((place) => place.id === saved.placeId)?.verified,
    true,
    JSON.stringify(saved.steps),
  );
  const placeId = saved.placeId;
  try {
    // Local + Remote: copies arrive on the storage.
    await settings.setMode("backups", "both", placeId);
    await backup("10.0.0.1", "core-1", 400, "hostname core-1\n! old");
    await backup("10.0.0.1", "core-1", 1, "hostname core-1\n! new");
    let sent = await sendNow();
    assert.equal(sent.lastOk, true, sent.lastError ?? "");
    assert.equal(
      (await there(placeId, "backups/config")).filter((key) => key.endsWith(".txt")).length,
      2,
      "both copies arrived",
    );

    // Remote: the files move there, and still open and compare.
    await settings.setMode("backups", "remote", placeId);
    sent = await sendNow();
    assert.equal(sent.lastOk, true, sent.lastError ?? "");
    assert.deepEqual(localCopies(), [], "nothing left on this server");
    files.forgetListing();
    const versions = await store.versions("10.0.0.1");
    assert.equal(versions.length, 2);
    const [newer, older] = await Promise.all(
      versions.map((version) => store.readVersion("10.0.0.1", version.id)),
    );
    assert.equal(newer, "hostname core-1\n! new", "opens from the storage");
    assert.equal(older, "hostname core-1\n! old");

    // Retention deletes old backups on the storage too (never a device's newest).
    const { removed } = await retention.saveRetention({
      backupDays: null,
      auditDays: null,
      storageBackupDays: 100,
      storageAuditDays: null,
    });
    assert.equal(removed.storageBackups, 1);
    assert.equal(
      (await there(placeId, "backups/config")).filter((key) => key.endsWith(".txt")).length,
      1,
    );
    await retention.saveRetention({
      backupDays: null,
      auditDays: null,
      storageBackupDays: null,
      storageAuditDays: null,
    });

    // Back to Local only: everything comes back.
    await settings.setMode("backups", "local");
    sent = await sendNow();
    assert.equal(sent.lastOk, true, sent.lastError ?? "");
    assert.equal(localCopies().length, 1, "back on this server");

    // The audit log: Local + Remote, Remote (read from there), back to Local.
    for (let i = 0; i < 3; i++)
      await audit.audit(`live.${target.kind}`, `entry ${i}`, { user: "owner", address: null });
    await settings.setMode("audit", "both", placeId);
    sent = await sendNow();
    assert.equal(sent.lastOk, true, sent.lastError ?? "");
    assert.ok((await there(placeId, "audit")).length > 0, "audit entries arrived");
    await settings.setMode("audit", "remote", placeId);
    await sendNow();
    assert.equal(
      (await audit.readAudit("", 1000)).entries.filter(
        (entry) => entry.action === `live.${target.kind}`,
      ).length,
      3,
      "read from the storage",
    );
    // Retention deletes old audit entries on the storage.
    const old = new Date(Date.now() - 500 * 86_400_000).toISOString();
    const { chunkKey } = await import("./sync.server.ts");
    await (await settings.savedBackend(placeId))!.put(
      chunkKey(old, old),
      Buffer.from(
        `${JSON.stringify({ at: old, user: "x", address: null, action: "old", detail: "" })}\n`,
      ),
    );
    const audited = await retention.saveRetention({
      backupDays: null,
      auditDays: null,
      storageBackupDays: null,
      storageAuditDays: 365,
    });
    assert.equal(audited.removed.storageAudit, 1);
    await retention.saveRetention({
      backupDays: null,
      auditDays: null,
      storageBackupDays: null,
      storageAuditDays: null,
    });
    await settings.setMode("audit", "local");
    await sendNow();
    assert.equal(
      (await audit.readAudit("", 1000)).entries.filter(
        (entry) => entry.action === `live.${target.kind}`,
      ).length,
      3,
      "back here",
    );
  } finally {
    await cleanUp(placeId);
    await settings.removeStorage(placeId).catch(() => undefined);
    // Start the next walkthrough from an empty server (this is a throwaway test folder).
    await rm(path.join(dir, "data", "backups", "config"), { recursive: true, force: true });
  }
}

test(
  "S3: test and save, Local + Remote, Remote, retention, back to Local, the audit log",
  { skip: !s3 && "no PORTBEE_LIVE_S3_* settings" },
  async () => {
    await walkthrough(s3Target(), s3Secrets());
  },
);

test(
  "Azure Blob: test and save, Local + Remote, Remote, retention, back to Local, the audit log",
  { skip: !azure && "no PORTBEE_LIVE_AZURE_* settings" },
  async () => {
    await walkthrough(azureTarget(), azureSecrets());
  },
);

test(
  "two storages: backups on S3, the audit log on Azure",
  { skip: !(s3 && azure) && "needs both S3 and Azure settings" },
  async () => {
    const a = await settings.saveStorage(s3Target(), s3Secrets(), null, null);
    const b = await settings.saveStorage(azureTarget(), azureSecrets(), null, null);
    try {
      await settings.setMode("backups", "both", a.placeId);
      await settings.setMode("audit", "both", b.placeId);
      await backup("10.0.0.2", "edge", 0, "hostname edge");
      await audit.audit("live.split", "one", { user: "owner", address: null });
      const sent = await sendNow();
      assert.equal(sent.lastOk, true, sent.lastError ?? "");
      assert.ok((await there(a.placeId, "backups")).length > 0, "backups went to S3");
      assert.equal((await there(a.placeId, "audit")).length, 0, "the audit log did not");
      assert.ok((await there(b.placeId, "audit")).length > 0, "the audit log went to Azure");
      assert.equal((await there(b.placeId, "backups")).length, 0, "backups did not");
    } finally {
      await settings.setMode("backups", "local");
      await settings.setMode("audit", "local");
      await sendNow().catch(() => undefined);
      await cleanUp(a.placeId);
      await cleanUp(b.placeId);
    }
  },
);
