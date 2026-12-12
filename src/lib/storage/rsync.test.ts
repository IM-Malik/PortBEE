import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const { startFakeSftp } = (await import("../../../scripts/fake-sftp.mjs")) as unknown as {
  startFakeSftp: (o: {
    port: number;
    root?: string;
  }) => Promise<{ close: () => void; root: string; clientKey: string }>;
};
process.chdir(await mkdtemp(path.join(tmpdir(), "rsync-settings-")));
const { probe } = await import("./backend.server.ts");
const { saveStorage, testStorage } = await import("./settings.server.ts");
const { DEFAULT_TARGET } = await import("./types.ts");
const { RsyncBackend } = await import("./rsync.server.ts");

const has = (program: string, flag = "--version") =>
  spawnSync(program, [flag], { stdio: "ignore" }).status === 0;
// rsync storage runs the rsync program: these tests need it here.
const skip = !has("rsync") ? "rsync isn't installed here" : false;

async function rsyncDaemon(port: number): Promise<{ root: string; stop: () => void }> {
  const dir = await mkdtemp(path.join(tmpdir(), "rsyncd-"));
  const root = path.join(dir, "share");
  await writeFile(path.join(dir, "secrets"), "store:store-pass\n", { mode: 0o600 });
  const asRoot = process.getuid?.() === 0;
  await writeFile(
    path.join(dir, "rsyncd.conf"),
    [
      "use chroot = no",
      `pid file = ${path.join(dir, "pid")}`,
      ...(asRoot ? ["uid = 0", "gid = 0"] : []),
      "[backups]",
      `path = ${root}`,
      "read only = no",
      "auth users = store",
      `secrets file = ${path.join(dir, "secrets")}`,
    ].join("\n"),
  );
  await import("node:fs/promises").then((fs) => fs.mkdir(root));
  const child: ChildProcess = spawn(
    "rsync",
    ["--daemon", "--no-detach", `--port=${port}`, `--config=${path.join(dir, "rsyncd.conf")}`],
    { stdio: "ignore" },
  );
  // Wait until it answers.
  for (let i = 0; i < 50; i++) {
    if (spawnSync("rsync", [`rsync://127.0.0.1:${port}/`], { stdio: "ignore" }).status === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { root, stop: () => child.kill() };
}

async function exercise(backend: InstanceType<typeof RsyncBackend>, folderOnDisk: string) {
  const steps: { ok: boolean; text: string }[] = [];
  assert.equal(await probe(backend, steps), true, JSON.stringify(steps));
  await backend.put("a/b/c it's [1].txt", Buffer.from("x"));
  await backend.put("a/d.txt", Buffer.from("y"));
  assert.deepEqual(await backend.list("a/"), ["a/b/c it's [1].txt", "a/d.txt"]);
  assert.deepEqual(await backend.list("none/"), []);
  assert.equal((await backend.get("a/b/c it's [1].txt"))?.toString(), "x");
  assert.equal(await backend.get("a/none.txt"), null);
  // Deleting one file touches nothing else; folders left empty go; deleting twice is fine.
  await backend.remove("a/b/c it's [1].txt");
  await backend.remove("a/b/c it's [1].txt");
  assert.deepEqual(await backend.list(""), ["a/d.txt"]);
  assert.deepEqual(await readdir(path.join(folderOnDisk, "a")), ["d.txt"]);
  await backend.remove("a/d.txt");
  assert.deepEqual(
    await readdir(folderOnDisk),
    [],
    "nothing left, the storage folder itself stays",
  );
}

test(
  "rsync server (daemon / NAS): write, read, list, delete; a wrong password or module is explained",
  { skip },
  async (t) => {
    const daemon = await rsyncDaemon(28730);
    t.after(() => daemon.stop());
    const base = {
      mode: "daemon" as const,
      host: "127.0.0.1",
      port: 28730,
      username: "store",
      module: "backups",
    };
    const backend = new RsyncBackend({ ...base, password: "store-pass", folder: "portbee/" });
    t.after(() => backend.close());
    await exercise(backend, path.join(daemon.root, "portbee"));

    const wrong = new RsyncBackend({ ...base, password: "nope", folder: "" });
    await assert.rejects(wrong.put("x.txt", Buffer.from("1")), /refused the username or password/);
    wrong.close();
    const noModule = new RsyncBackend({
      ...base,
      module: "nothere",
      password: "store-pass",
      folder: "",
    });
    await assert.rejects(noModule.put("x.txt", Buffer.from("1")), /no module called "nothere"/);
    noModule.close();
  },
);

test(
  "rsync over SSH with a key: the server's key is checked, then rsync works",
  { skip },
  async (t) => {
    const fake = await startFakeSftp({ port: 22821 });
    t.after(() => fake.close());
    // The fake server runs the real rsync with its own paths: the folder is a real one.
    const folder = await mkdtemp(path.join(tmpdir(), "rsync-ssh-"));
    const backend = new RsyncBackend({
      mode: "ssh",
      host: "127.0.0.1",
      port: 22821,
      username: "store",
      password: null,
      privateKey: fake.clientKey,
      passphrase: null,
      folder,
      hostKey: null,
    });
    t.after(() => backend.close());
    await exercise(backend, folder);
    assert.match(backend.seenKey ?? "", /^SHA256:/);

    const pinned = new RsyncBackend({
      mode: "ssh",
      host: "127.0.0.1",
      port: 22821,
      username: "store",
      password: null,
      privateKey: fake.clientKey,
      passphrase: null,
      folder,
      hostKey: "SHA256:not-the-key",
    });
    await assert.rejects(pinned.put("x.txt", Buffer.from("1")), /key changed/);
    pinned.close();
  },
);

test("rsync over SSH with a password (no sshpass needed)", { skip }, async (t) => {
  const fake = await startFakeSftp({ port: 22822 });
  t.after(() => fake.close());
  const folder = await mkdtemp(path.join(tmpdir(), "rsync-pw-"));
  const backend = new RsyncBackend({
    mode: "ssh",
    host: "127.0.0.1",
    port: 22822,
    username: "store",
    password: "store-pass",
    privateKey: null,
    passphrase: null,
    folder,
    hostKey: null,
  });
  t.after(() => backend.close());
  await backend.put("one.txt", Buffer.from("1"));
  assert.equal(await readFile(path.join(folder, "one.txt"), "utf8"), "1");
  const wrong = new RsyncBackend({
    mode: "ssh",
    host: "127.0.0.1",
    port: 22822,
    username: "store",
    password: "nope",
    privateKey: null,
    passphrase: null,
    folder,
    hostKey: null,
  });
  await assert.rejects(wrong.put("x.txt", Buffer.from("1")), /refused the login/);
  wrong.close();
});

test("Settings → Data storage: Test and Save work for both rsync kinds", { skip }, async (t) => {
  const daemon = await rsyncDaemon(28731);
  t.after(() => daemon.stop());
  const nas = {
    ...DEFAULT_TARGET,
    kind: "rsyncd" as const,
    host: "127.0.0.1",
    port: 28731,
    username: "store",
    rsyncModule: "backups",
    prefix: "portbee",
  };
  const tested = await testStorage(nas, { password: "store-pass" });
  assert.equal(tested.ok, true, JSON.stringify(tested.steps));
  assert.match(
    tested.steps.map((step) => step.text).join("\n"),
    /This server: rsync version[\s\S]*Reached the rsync module "backups"/,
  );
  const saved = await saveStorage(nas, { password: "store-pass" }, null);
  assert.equal(saved.view.verified, true, JSON.stringify(saved.steps));
  assert.equal(saved.view.target?.prefix, "portbee/");
  await assert.rejects(
    saveStorage({ ...nas, rsyncModule: "bad module!" }, {}, null),
    /module's name/,
  );

  // rsync over SSH: Test shows the server's key; Save trusts it.
  const fake = await startFakeSftp({ port: 22823 });
  t.after(() => fake.close());
  const folder = await mkdtemp(path.join(tmpdir(), "rsync-save-"));
  const overSsh = {
    ...DEFAULT_TARGET,
    kind: "rsync" as const,
    host: "127.0.0.1",
    port: 22823,
    username: "store",
    auth: "key" as const,
    folder,
  };
  const first = await testStorage(overSsh, { privateKey: fake.clientKey });
  assert.equal(first.ok, true, JSON.stringify(first.steps));
  assert.match(first.hostKey ?? "", /^SHA256:/);
  // Each part checked on its own: rsync here, the sign-in, rsync on the storage server.
  assert.match(
    first.steps.map((step) => step.text).join("\n"),
    /This server: rsync version[\s\S]*Signed in to 127\.0\.0\.1:22823 as store[\s\S]*Storage server: rsync version/,
  );
  await assert.rejects(
    saveStorage(overSsh, { privateKey: fake.clientKey }, null),
    /Press Test first/,
  );
  const trusted = await saveStorage(overSsh, { privateKey: fake.clientKey }, first.hostKey);
  assert.equal(trusted.view.verified, true, JSON.stringify(trusted.steps));
  assert.equal(trusted.view.target?.hostKey, first.hostKey);
});
