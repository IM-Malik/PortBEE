import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

process.chdir(await mkdtemp(path.join(tmpdir(), "official-")));
const { checkBuild, signBuild, MANIFEST_FILE } =
  (await import("../../../scripts/release/manifest.mjs")) as typeof import("../../../scripts/release/manifest.mjs");
const { getLicenseStatus, installLicense, setPublicKeyForTests } =
  await import("./store.server.ts");
const { setBuildForTests } = await import("./official.server.ts");

const pair = () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privatePem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
};
const owner = pair();

async function fakeBuild(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "build-"));
  await mkdir(path.join(root, "server", "chunks"), { recursive: true });
  await writeFile(path.join(root, "server", "index.mjs"), "export {};\n");
  await writeFile(
    path.join(root, "server", "chunks", "edition.mjs"),
    "export const FREE = { switches: 10 };\n",
  );
  await writeFile(path.join(root, "nitro.json"), "{}\n");
  return root;
}
async function signed(root: string, key = owner.privatePem) {
  await writeFile(path.join(root, MANIFEST_FILE), JSON.stringify(signBuild(root, key, "1.2.3")));
}

test("an untouched signed build is official", async () => {
  const root = await fakeBuild();
  await signed(root);
  const check = checkBuild(root, owner.publicPem);
  assert.equal(check.state, "official");
  assert.ok(check.state === "official" && check.version === "1.2.3" && check.files === 3);
});

test("changing, adding or removing any file makes it unofficial, and says which", async () => {
  const root = await fakeBuild();
  await signed(root);
  await writeFile(
    path.join(root, "server", "chunks", "edition.mjs"),
    "export const FREE = { switches: 100000 };\n",
  );
  await writeFile(path.join(root, "server", "extra.mjs"), "1\n");
  await rm(path.join(root, "nitro.json"));
  const check = checkBuild(root, owner.publicPem);
  assert.equal(check.state, "unofficial");
  assert.deepEqual(check.state === "unofficial" ? check.changed.sort() : [], [
    "nitro.json (missing)",
    "server/chunks/edition.mjs (changed)",
    "server/extra.mjs (added)",
  ]);
});

test("an unsigned build, or one signed with another key, is unofficial", async () => {
  const root = await fakeBuild();
  assert.match(
    checkBuild(root, owner.publicPem).state === "unofficial"
      ? (checkBuild(root, owner.publicPem) as { reason: string }).reason
      : "",
    /isn't signed/,
  );
  await signed(root, pair().privatePem);
  const check = checkBuild(root, owner.publicPem);
  assert.equal(check.state, "unofficial");
  assert.match(
    check.state === "unofficial" ? check.reason : "",
    /isn't signed with the PortBee release key/,
  );
});

test("an unofficial build accepts no license keys; an official one does", async () => {
  const keys = await mkdtemp(path.join(tmpdir(), "keys-"));
  await writeFile(path.join(keys, "private.pem"), owner.privatePem);
  await writeFile(path.join(keys, "public.pem"), owner.publicPem);
  setPublicKeyForTests(owner.publicPem);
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
  const key = out.split("\n").find((line) => line.startsWith("PB1."))!;

  const root = await fakeBuild();
  await signed(root);
  setBuildForTests({ root, publicKey: owner.publicPem });
  await installLicense(key);
  assert.equal((await getLicenseStatus()).state, "active");

  // Someone edits the build: the key on file stops counting, and a new one can't be activated.
  await writeFile(
    path.join(root, "server", "chunks", "edition.mjs"),
    "export const FREE = { switches: 100000 };\n",
  );
  setBuildForTests({ root, publicKey: owner.publicPem });
  const status = await getLicenseStatus();
  assert.equal(status.state, "invalid");
  assert.match(status.state === "invalid" ? status.error : "", /unofficial build/);
  await assert.rejects(installLicense(key), /unofficial build/);
  setBuildForTests(null);
});

test("a developer key works on an unofficial build, but only on its own installation", async () => {
  const keys = await mkdtemp(path.join(tmpdir(), "keys-"));
  await writeFile(path.join(keys, "private.pem"), owner.privatePem);
  await writeFile(path.join(keys, "public.pem"), owner.publicPem);
  setPublicKeyForTests(owner.publicPem);
  const script = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../scripts/license/license.mjs",
  );
  const run = (...args: string[]) =>
    execFileSync(process.execPath, [script, ...args, "--keys", keys], { encoding: "utf8" });
  const keyOf = (out: string) => out.split("\n").find((line) => line.startsWith("PB1."))!;
  const { installId } = await import("./install.server.ts");
  const here = await installId();

  // Unsigned build, as on a test server that builds from the source.
  const root = await fakeBuild();
  setBuildForTests({ root, publicKey: owner.publicPem });

  // A normal key is refused there; the developer key for this installation works.
  await assert.rejects(
    installLicense(keyOf(run("issue", "--customer", "T", "--plan", "pro", "--install", here))),
    /unofficial build/,
  );
  const devOut = run("developer", "--install", here);
  assert.match(devOut, /Developer key/);
  await installLicense(keyOf(devOut));
  const status = await getLicenseStatus();
  assert.equal(status.state, "active");
  assert.equal(status.state === "active" && status.license.plan, "enterprise");

  // The developer key for another installation is refused (and doesn't say which one it is for).
  await assert.rejects(
    installLicense(keyOf(run("developer", "--install", "PBI-AAAA-BBBB-CCCC"))),
    /different installation/,
  );
  // A developer key must be locked to one installation.
  assert.throws(() => run("developer"), /must be locked to one installation/);
  assert.throws(() => run("developer", "--install", "any"), /must be locked to one installation/);
  setBuildForTests(null);
});

test("the maintenance window: a key covers versions released before its end; developer keys and source builds aren't affected", async () => {
  const keys = await mkdtemp(path.join(tmpdir(), "keys-"));
  await writeFile(path.join(keys, "private.pem"), owner.privatePem);
  await writeFile(path.join(keys, "public.pem"), owner.publicPem);
  setPublicKeyForTests(owner.publicPem);
  const script = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../scripts/license/license.mjs",
  );
  const keyOf = (...args: string[]) =>
    execFileSync(process.execPath, [script, ...args, "--keys", keys], { encoding: "utf8" })
      .split("\n")
      .find((line) => line.startsWith("PB1."))!;

  // An official build released on 2098-06-01.
  const root = await fakeBuild();
  await writeFile(
    path.join(root, MANIFEST_FILE),
    JSON.stringify(signBuild(root, owner.privatePem, "3.0.0", { released: "2098-06-01" })),
  );
  setBuildForTests({ root, publicKey: owner.publicPem });

  // A key that ends before that release: refused when pasted, and the Community limits if already saved.
  await assert.rejects(
    installLicense(keyOf("issue", "--customer", "T", "--plan", "pro", "--expires", "2098-01-01")),
    /covers PortBee versions released until 2098-01-01.*3\.0\.0.*2098-06-01/,
  );
  // A key that ends after it: fine.
  await installLicense(
    keyOf("issue", "--customer", "T", "--plan", "pro", "--expires", "2099-01-01"),
  );
  assert.equal((await getLicenseStatus()).state, "active");
  // A developer key isn't held to the window.
  const { installId } = await import("./install.server.ts");
  await installLicense(
    keyOf("developer", "--install", await installId(), "--expires", "2098-01-01"),
  );
  assert.equal((await getLicenseStatus()).state, "active");
  setBuildForTests(null);
});
