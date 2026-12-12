import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// The module keeps the key in memory once read, so each case loads its own copy.
let copy = 0;
const fresh = async () =>
  (await import(
    `./secret-box.server.ts?case=${++copy}`
  )) as typeof import("./secret-box.server.ts");

test("no key file: one is made; secrets seal and open", async () => {
  process.chdir(await mkdtemp(path.join(tmpdir(), "key-new-")));
  const box = await fresh();
  const sealed = box.seal("tacacs-password");
  assert.equal(box.open(sealed), "tacacs-password");
  assert.equal(
    Buffer.from((await readFile("data/encryption-key", "utf8")).trim(), "base64").length,
    32,
  );
});

test("a damaged key file is never replaced (S-17): it stops with a clear message, and the file is left as it was", async () => {
  process.chdir(await mkdtemp(path.join(tmpdir(), "key-bad-")));
  await mkdir("data");
  await writeFile("data/encryption-key", "cut-off\n");
  const box = await fresh();
  assert.throws(
    () => box.seal("x"),
    /data\/encryption-key is damaged.*won't replace it.*Put back a copy/,
  );
  assert.equal(await readFile("data/encryption-key", "utf8"), "cut-off\n", "untouched");
});
