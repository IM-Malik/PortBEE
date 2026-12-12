import assert from "node:assert/strict";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const { startFakeSftp } = (await import("../../../scripts/fake-sftp.mjs")) as unknown as {
  startFakeSftp: (o: { port: number }) => Promise<{ close: () => void; root: string }>;
};
const { checkKey, probe } = await import("./backend.server.ts");
const { signV4 } = await import("./s3.server.ts");
const { SshBackend } = await import("./ssh.server.ts");
const { ShareBackend, shareRoot } = await import("./share.server.ts");

const EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const example = {
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  region: "us-east-1",
  payloadHash: EMPTY,
};

test("S3 signing matches AWS's published examples", () => {
  const get = signV4({
    ...example,
    method: "GET",
    path: "/test.txt",
    query: {},
    headers: {
      host: "examplebucket.s3.amazonaws.com",
      range: "bytes=0-9",
      "x-amz-content-sha256": EMPTY,
      "x-amz-date": "20130524T000000Z",
    },
  });
  assert.match(get, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
  const list = signV4({
    ...example,
    method: "GET",
    path: "/",
    query: { "max-keys": "2", prefix: "J" },
    headers: {
      host: "examplebucket.s3.amazonaws.com",
      "x-amz-content-sha256": EMPTY,
      "x-amz-date": "20130524T000000Z",
    },
  });
  assert.match(list, /Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7$/);
});

test("storage paths can't leave the storage folder", () => {
  for (const bad of ["", "/abs", "../x", "a/../b", "a//b", "./a", "a/."])
    assert.throws(() => checkKey(bad), /Not a storage path/, bad);
  assert.equal(
    checkKey("backups/config/run/core 1_10.0.0.1.txt"),
    "backups/config/run/core 1_10.0.0.1.txt",
  );
  assert.equal(shareRoot("\\\\fs1\\backups\\portbee"), "\\\\fs1\\backups");
});

test("SFTP and SCP storage: write, read, list, delete; empty folders are cleaned up", async (t) => {
  const fake = await startFakeSftp({ port: 22812 });
  t.after(() => fake.close());
  for (const protocol of ["sftp", "scp"] as const) {
    const backend = new SshBackend({
      protocol,
      host: "127.0.0.1",
      port: 22812,
      username: "store",
      password: "store-pass",
      privateKey: null,
      passphrase: null,
      folder: "/srv/pc",
      hostKey: null,
    });
    const steps: { ok: boolean; text: string }[] = [];
    assert.equal(await probe(backend, steps), true, `${protocol}: ${JSON.stringify(steps)}`);
    await backend.put("a/b/c it's.txt", Buffer.from("x"));
    assert.deepEqual(await backend.list("a/"), ["a/b/c it's.txt"]);
    assert.equal((await backend.get("a/b/c it's.txt"))?.toString(), "x");
    assert.equal(await backend.get("a/none.txt"), null);
    await backend.remove("a/b/c it's.txt");
    assert.deepEqual(
      await readdir(path.join(fake.root, "srv/pc")),
      [],
      `${protocol}: nothing left`,
    );
    backend.close();
  }
});

test("SFTP storage reconnects after the connection is dropped", async (t) => {
  const fake = await startFakeSftp({ port: 22813 });
  t.after(() => fake.close());
  const backend = new SshBackend({
    protocol: "sftp",
    host: "127.0.0.1",
    port: 22813,
    username: "store",
    password: "store-pass",
    privateKey: null,
    passphrase: null,
    folder: "/srv/pc",
    hostKey: null,
  });
  await backend.put("one.txt", Buffer.from("1"));
  // The server (or a firewall) drops the connection while it sits idle.
  const conn = (
    backend as unknown as { conn: { end: () => void; once: (e: string, f: () => void) => void } }
  ).conn;
  await new Promise<void>((resolve) => {
    conn.once("close", () => resolve());
    conn.end();
  });
  await backend.put("two.txt", Buffer.from("2"));
  assert.deepEqual((await backend.list("")).sort(), ["one.txt", "two.txt"]);
  backend.close();
});

test("share storage on a folder: the same, and a UNC path is explained off Windows", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "share-"));
  const backend = new ShareBackend({ sharePath: root, user: "", password: null });
  assert.equal(await probe(backend, []), true);
  if (process.platform !== "win32") {
    assert.throws(
      () => new ShareBackend({ sharePath: "\\\\fs1\\backups", user: "", password: null }),
      /Mount the share first/,
    );
  }
});
