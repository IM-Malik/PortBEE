import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Encrypting config backups here, on storage, or both (audit S-18).
const dir = await mkdtemp(path.join(tmpdir(), "backup-encryption-"));
await mkdir(path.join(dir, "data"));
process.chdir(dir);
const shareDir = path.join(dir, "share");

const settings = await import("./settings.server.ts");
const storage = await import("../storage/settings.server.ts");
const { sendNow } = await import("../storage/sync.server.ts");
const files = await import("../storage/files.server.ts");
const copies = await import("./copies.server.ts");
const encryption = await import("./encryption.server.ts");
const { DEFAULT_TARGET } = await import("../storage/types.ts");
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

const MAGIC = "PORTBEE-ENC1\n";
const secret = (name: string) => `hostname ${name}\nenable secret 9 $9$verysecret\n`;
async function backup(ip: string, name: string, secondsAgo: number) {
  const at = new Date(Date.now() - secondsAgo * 1000);
  const id = await copies.newRunFolder(at);
  await copies.writeCopy(
    id,
    {
      at: at.toISOString(),
      refreshedAt: null,
      changed: true,
      by: "owner",
      how: "manual",
      commands: ["sh run"],
      bytes: 10,
      vendor: "cisco",
      hash: at.toISOString(),
      name,
      ip,
    },
    secret(name),
  );
  return id;
}
/** Each .txt copy under a folder, with its raw contents. */
function rawCopies(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (folder: string) => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".txt")) out.set(entry.name, readFileSync(full, "latin1"));
    }
  };
  walk(root);
  return out;
}
const here = () => rawCopies(copies.configDir());
const there = () => rawCopies(path.join(shareDir, "backups"));
const encrypted = (text: string | undefined) => Boolean(text?.startsWith(MAGIC));

test("off by default: copies are saved as they are", async () => {
  assert.equal((await settings.loadSettings()).encrypt, "off");
  assert.equal((await settings.loadSettings()).keyId, null, "no key until one is needed");
  const id = await backup("10.1.0.1", "plain", 50);
  assert.equal(here().get("plain_10.1.0.1.txt"), secret("plain"));
  assert.equal(await copies.readCopy("10.1.0.1", id), secret("plain"));
});

test("here only: the copy on disk is encrypted, and opens as usual", async () => {
  await settings.saveEncrypt("here");
  const id = await backup("10.1.0.2", "here", 40);
  const raw = here().get("here_10.1.0.2.txt");
  assert.ok(encrypted(raw), "encrypted on disk");
  assert.equal(raw!.includes("verysecret"), false, "the secret isn't readable in the file");
  assert.equal(await copies.readCopy("10.1.0.2", id), secret("here"), "opens as usual");
  assert.ok((await settings.loadSettings()).keyId, "a key was made");
  // The earlier, plain copy still opens.
  assert.equal(here().get("plain_10.1.0.1.txt"), secret("plain"));
});

test("storage only, both, here only: each place gets the form chosen for it", async () => {
  await license();
  const saved = await storage.saveStorage(
    { ...DEFAULT_TARGET, kind: "smb", sharePath: shareDir },
    {},
    null,
  );
  assert.equal(saved.view.verified, true, JSON.stringify(saved.steps));
  await storage.setMode("backups", "both");

  await settings.saveEncrypt("storage");
  await backup("10.1.0.3", "stored", 30);
  const sent = await sendNow();
  assert.equal(sent.lastOk, true, sent.lastError ?? "");
  assert.equal(here().get("stored_10.1.0.3.txt"), secret("stored"), "plain here");
  assert.ok(encrypted(there().get("stored_10.1.0.3.txt")), "encrypted on storage");
  // A copy encrypted here (made with "here only") goes to storage encrypted too.
  assert.ok(encrypted(there().get("here_10.1.0.2.txt")));
  // A plain copy from before goes encrypted.
  assert.ok(encrypted(there().get("plain_10.1.0.1.txt")));

  await settings.saveEncrypt("both");
  await backup("10.1.0.4", "both", 20);
  await sendNow();
  assert.ok(encrypted(here().get("both_10.1.0.4.txt")));
  assert.ok(encrypted(there().get("both_10.1.0.4.txt")));

  await settings.saveEncrypt("here");
  await backup("10.1.0.5", "onlyhere", 10);
  await sendNow();
  assert.ok(encrypted(here().get("onlyhere_10.1.0.5.txt")));
  assert.equal(
    there().get("onlyhere_10.1.0.5.txt"),
    secret("onlyhere"),
    "sent as it is when storage isn't chosen",
  );
});

test("browsing from storage opens encrypted copies there", async () => {
  await storage.setMode("backups", "remote");
  await sendNow();
  files.forgetListing();
  assert.equal(here().size, 0, "moved to storage");
  const [id] = (await copies.allCopies()).get("10.1.0.4")!;
  assert.equal(await copies.readCopy("10.1.0.4", id), secret("both"));
});

test("the key: downloaded, missing on a rebuilt server, imported, and every copy opens again", async () => {
  const exported = await encryption.exportKey();
  assert.match(exported.text, /^portbee-backup-key-v1:/);
  const [id] = (await copies.allCopies()).get("10.1.0.4")!;
  // A rebuilt server: same storage, no keys.
  rmSync(path.join("data", "backup-keys.json"));
  await assert.rejects(copies.readCopy("10.1.0.4", id), /key this server doesn't have/);
  await assert.rejects(encryption.importKey("not a key"), /isn't a PortBee backup key/);
  await assert.rejects(
    encryption.importKey("portbee-backup-key-v1:AAAA"),
    /incomplete/,
    "a cut-off key",
  );
  assert.equal(await encryption.importKey(exported.text), exported.id);
  assert.equal(await copies.readCopy("10.1.0.4", id), secret("both"));
  // Importing another key: new copies use it, older ones still open.
  const other = `portbee-backup-key-v1:${Buffer.alloc(32, 7).toString("base64")}`;
  const otherId = await encryption.importKey(other);
  assert.notEqual(otherId, exported.id);
  assert.equal((await settings.loadSettings()).keyId, otherId);
  assert.equal(await copies.readCopy("10.1.0.4", id), secret("both"), "the earlier key stays");
});

test("bringing backups back keeps them in the form chosen for here", async () => {
  await settings.saveEncrypt("off");
  await storage.setMode("backups", "local");
  await sendNow();
  const back = here();
  assert.ok(back.size >= 5, "back here");
  for (const [name, raw] of back) assert.equal(encrypted(raw), false, `${name} plain here`);
  assert.equal(back.get("both_10.1.0.4.txt"), secret("both"));
});

test("a changed encrypted copy is refused, not shown wrong", async () => {
  const data = await encryption.encryptBackup(Buffer.from("hostname x\n"));
  data[data.length - 1] ^= 1;
  await assert.rejects(encryption.decryptBackup(data), /damaged or was changed/);
});
