import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const dir = await mkdtemp(path.join(tmpdir(), "mount-"));
process.chdir(dir);
// Whatever is installed on the machine running the tests: no share helper, unless a test says so.
process.env.PORTBEE_MOUNT_HELPER = path.join(dir, "no-helper");
// Shares may be mounted in the test folder (and /mnt, as on a server).
process.env.PORTBEE_MOUNT_PLACES = `${dir}:/mnt`;
const mount = await import("./mount.server.ts");
const { cleanTarget, openBackend } = await import("./settings.server.ts");
const { probe } = await import("./backend.server.ts");
const { DEFAULT_TARGET } = await import("./types.ts");

const mountsFile = path.join(dir, "mounts");
const fstabFile = path.join(dir, "fstab");
const user = { user: "portbee", uid: 1001, gid: 1001, root: false };

type Call = { cmd: string; args: string[]; credentials: string | null; input?: string };

/** A pretend mount: records the call, reads the credentials file it was given, and "mounts" it. */
function fakeMount(result: { code: number; stderr?: string } = { code: 0 }) {
  const calls: Call[] = [];
  const run = async (cmd: string, args: string[], input?: string) => {
    const opts = args[args.indexOf("-o") + 1] ?? "";
    const credPath = opts.match(/credentials=([^,]+)/)?.[1] ?? null;
    calls.push({
      cmd,
      args,
      credentials: credPath ? await readFile(credPath, "utf8") : null,
      input,
    });
    if (result.code === 0) {
      const rest = cmd === "sudo" ? args.slice(2) : args;
      const [source, point] = rest[0] === "-t" ? [rest[2], rest[3]] : ["//fs1/backups", rest[0]];
      await appendFile(
        mountsFile,
        `${source.replace(/ /g, "\\040")} ${point.replace(/ /g, "\\040")} cifs rw 0 0\n`,
      );
    }
    return { code: result.code, stdout: "", stderr: result.stderr ?? "" };
  };
  return { calls, run };
}

const reset = async (mounts: string, fstab: string | null, run = fakeMount().run, runAs = user) => {
  await writeFile(mountsFile, mounts);
  if (fstab !== null) await writeFile(fstabFile, fstab);
  mount.setMountEnvForTests({
    run,
    mounts: mountsFile,
    fstab: fstab === null ? path.join(dir, "no-fstab") : fstabFile,
    runAs,
  });
};

test("finds network shares mounted now and in /etc/fstab, never their options", async () => {
  await reset(
    "/dev/sda1 / ext4 rw 0 0\n//fs1/backups /mnt/my\\040backups cifs rw,username=x,password=secret 0 0\nnas:/vol1 /mnt/nfs nfs4 rw 0 0\n",
    "# comment\nUUID=abc / ext4 defaults 0 1\n//fs1/backups /mnt/my\\040backups cifs credentials=/root/c 0 0\n//fs2/archive /mnt/archive cifs password=hunter2,_netdev 0 0\n",
  );
  const listing = await mount.listMounts();
  assert.equal(listing.fstab, "read");
  assert.deepEqual(listing.mounts, [
    {
      source: "//fs2/archive",
      mountPoint: "/mnt/archive",
      type: "cifs",
      mounted: false,
      inFstab: true,
    },
    {
      source: "//fs1/backups",
      mountPoint: "/mnt/my backups",
      type: "cifs",
      mounted: true,
      inFstab: true,
    },
    { source: "nas:/vol1", mountPoint: "/mnt/nfs", type: "nfs4", mounted: true, inFstab: false },
  ]);
  assert.doesNotMatch(JSON.stringify(listing), /secret|hunter2|credentials/);

  // No permission to read fstab (a folder stands in for it here): only what is mounted now.
  mount.setMountEnvForTests({ mounts: mountsFile, fstab: dir, runAs: user });
  const blocked = await mount.listMounts();
  assert.equal(blocked.fstab, "unreadable");
  assert.equal(blocked.mounts.length, 2);
  mount.setMountEnvForTests({ mounts: mountsFile, fstab: path.join(dir, "none"), runAs: user });
  assert.equal((await mount.listMounts()).fstab, "missing");
});

test("mounting a share: through sudo -n, the password in a file that is deleted after", async () => {
  const fake = fakeMount();
  await reset("", "", fake.run);
  const point = path.join(dir, "mnt-a");
  await mount.ensureMounted({
    type: "cifs",
    source: "\\\\fs1\\backups",
    mountPoint: point,
    user: "CORP\\svc-portbee",
    password: "p@ss,word",
    version: "3.0",
    extra: "seal",
  });
  assert.equal(fake.calls.length, 1);
  const call = fake.calls[0];
  assert.equal(call.cmd, "sudo");
  assert.deepEqual(call.args.slice(0, 6), ["-n", "mount", "-t", "cifs", "//fs1/backups", point]);
  assert.match(
    call.args[7],
    /^credentials=[^,]+,uid=1001,gid=1001,file_mode=0600,dir_mode=0700,vers=3\.0,seal,nosuid,nodev,noexec$/,
  );
  assert.equal(call.credentials, "username=svc-portbee\npassword=p@ss,word\ndomain=CORP\n");
  assert.doesNotMatch(call.args.join(" "), /p@ss/, "never on the command line");
  const left = (await import("node:fs/promises")).readdir(path.join(dir, "data"));
  assert.deepEqual(
    (await left).filter((name) => name.endsWith(".cred")),
    [],
    "credentials file removed",
  );

  // Already mounted: nothing to do.
  await mount.ensureMounted({
    type: "cifs",
    source: "//FS1/backups/",
    mountPoint: point,
    user: "",
    password: null,
    version: "",
    extra: "",
  });
  assert.equal(fake.calls.length, 1);
  // Something else on that folder: refused.
  await assert.rejects(
    mount.ensureMounted({
      type: "cifs",
      source: "//fs9/other",
      mountPoint: point,
      user: "",
      password: null,
      version: "",
      extra: "",
    }),
    /Something else is mounted/,
  );
});

test("as root, mount runs directly; guest without an account", async () => {
  const fake = fakeMount();
  await reset("", "", fake.run, { ...user, uid: 0, gid: 0, root: true, user: "root" });
  await mount.ensureMounted({
    type: "cifs",
    source: "//fs1/public",
    mountPoint: path.join(dir, "mnt-g"),
    user: "",
    password: null,
    version: "",
    extra: "",
  });
  assert.equal(fake.calls[0].cmd, "mount");
  assert.match(fake.calls[0].args.at(-1)!, /^guest,uid=0,gid=0/);
});

test("mount failures are explained", async () => {
  const o = {
    type: "cifs" as const,
    source: "//fs1/backups",
    mountPoint: path.join(dir, "mnt-b"),
    user: "svc",
    password: "x",
    version: "",
    extra: "",
  };
  const cases: [string, RegExp][] = [
    [
      "sudo: a password is required",
      /needs root, and PortBee runs as portbee.*\/etc\/fstab.*\/\/fs1\/backups .*mnt-b cifs credentials=\/etc\/portbee-share\.cred,uid=1001,gid=1001,.*_netdev,nofail 0 0/,
    ],
    ["mount error(13): Permission denied", /refused the account svc or its password/],
    ["mount error(2): No such file or directory", /no share \/\/fs1\/backups/],
    ["mount error(112): Host is down", /Can't reach the file server.*445/],
    ["mount: /mnt/x: unknown filesystem type 'cifs'.", /install cifs-utils/],
    ["mount error(95): Operation not supported", /Try another SMB version/],
  ];
  for (const [stderr, expected] of cases) {
    await reset("", "", fakeMount({ code: 32, stderr }).run);
    await assert.rejects(mount.ensureMounted(o), expected, stderr);
  }
});

test("mount details are checked before anything runs", () => {
  const ok = {
    type: "cifs" as const,
    source: "//fs1/backups",
    mountPoint: "/mnt/portbee",
    user: "",
    password: null,
    version: "",
    extra: "",
  };
  assert.doesNotThrow(() => mount.checkMountOptions(ok));
  assert.throws(() => mount.checkMountOptions({ ...ok, source: "fs1/backups" }), /share's address/);
  assert.throws(() => mount.checkMountOptions({ ...ok, mountPoint: "/etc" }), /folder of its own/);
  assert.throws(
    () => mount.checkMountOptions({ ...ok, mountPoint: "/usr/local/x" }),
    /folder of its own/,
  );
  assert.throws(() => mount.checkMountOptions({ ...ok, mountPoint: "mnt" }), /full path/);
  assert.throws(() => mount.checkMountOptions({ ...ok, extra: "seal;reboot" }), /comma-separated/);
  assert.throws(() => mount.checkMountOptions({ ...ok, extra: "password=x" }), /own boxes/);
  assert.throws(
    () => mount.checkMountOptions({ ...ok, type: "nfs", source: "//fs1/x" }),
    /NFS export/,
  );
  assert.doesNotThrow(() =>
    mount.checkMountOptions({
      ...ok,
      type: "nfs",
      source: "nas:/volume1/backups",
      extra: "nfsvers=4.1",
    }),
  );
  // The helper's rules, also when PortBee mounts by itself as root (audit S-3).
  assert.throws(
    () => mount.checkMountOptions({ ...ok, mountPoint: "/root/.ssh" }),
    /folder inside/,
  );
  assert.throws(
    () => mount.checkMountOptions({ ...ok, mountPoint: "/var/spool/cron/crontabs" }),
    /folder inside/,
  );
  assert.throws(
    () => mount.checkMountOptions({ ...ok, mountPoint: "/home/someone/x" }),
    /folder inside/,
  );
  assert.throws(
    () => mount.checkMountOptions({ ...ok, mountPoint: "/mnt" }),
    /folder inside/,
    "the place itself, not a folder in it",
  );
  for (const extra of [
    "suid",
    "exec",
    "dev",
    "bind",
    "remount",
    "x-systemd.automount",
    "helper=x",
    "creds=/root/.smbcredentials",
    "file_mode=4777",
  ]) {
    assert.throws(
      () => mount.checkMountOptions({ ...ok, extra }),
      /isn't allowed|own boxes/,
      extra,
    );
  }
  assert.doesNotThrow(() =>
    mount.checkMountOptions({ ...ok, extra: "seal,vers=3.0,sec=ntlmssp,iocharset=utf8" }),
  );
});

test("a folder on an fstab share that isn't mounted: mounted first, or refused", async () => {
  const point = path.join(dir, "mnt-f");
  const fstab = `//fs1/backups ${point} cifs credentials=/root/c 0 0\n`;
  const fake = fakeMount();
  await reset("", fstab, fake.run);
  await mount.ensureFolderMounted(`${point}/portbee`);
  assert.deepEqual(fake.calls[0].args, ["-n", "mount", point]);

  await reset("", fstab, fakeMount({ code: 1, stderr: "sudo: a password is required" }).run);
  await assert.rejects(
    mount.ensureFolderMounted(`${point}/portbee`),
    /isn't mounted on .*mnt-f right now.*sudo mount/,
  );
  // Not on an fstab share: nothing to check.
  await assert.doesNotReject(mount.ensureFolderMounted(path.join(dir, "elsewhere")));
});

test("storage with Let PortBee mount it: mounts, then keeps data in the folder inside", async () => {
  const fake = fakeMount();
  await reset("", "", fake.run);
  const point = path.join(dir, "mnt-s");
  await mkdir(point, { recursive: true });
  const target = cleanTarget({
    ...DEFAULT_TARGET,
    kind: "smb",
    shareHow: "mount",
    shareSource: "\\\\fs1\\backups\\",
    mountPoint: `${point}/`,
    prefix: "/pb/",
    shareUser: "svc",
  });
  assert.equal(target.shareSource, "//fs1/backups");
  assert.equal(target.sharePath, `${point}/pb`);
  const backend = openBackend(target, () => "pw");
  const steps: { ok: boolean; text: string }[] = [];
  assert.equal(await probe(backend, steps), true, JSON.stringify(steps));
  assert.equal(fake.calls.length, 1, "mounted once");
  assert.match(fake.calls[0].credentials ?? "", /username=svc\npassword=pw/);
  assert.throws(
    () =>
      cleanTarget({
        ...DEFAULT_TARGET,
        kind: "smb",
        shareHow: "mount",
        shareSource: "",
        mountPoint: "/mnt/x",
      }),
    /share's address/,
  );
  assert.throws(
    () => cleanTarget({ ...DEFAULT_TARGET, kind: "smb", shareHow: "folder", sharePath: "" }),
    /mounted on/,
  );
});

test("with the share helper installed (install.sh --allow-mount), mount goes through it", async () => {
  const fake = fakeMount();
  await reset("", "", fake.run);
  const helper = path.join(dir, "portbee-mount");
  await writeFile(helper, "#!/bin/sh\n");
  process.env.PORTBEE_MOUNT_HELPER = helper;
  try {
    const point = path.join(dir, "mnt-helper");
    await mount.ensureMounted({
      type: "nfs",
      source: "nas:/volume1/backups",
      mountPoint: point,
      user: "",
      password: null,
      version: "",
      extra: "",
    });
    assert.deepEqual(fake.calls[0].args.slice(0, 6), [
      "-n",
      helper,
      "-t",
      "nfs",
      "nas:/volume1/backups",
      point,
    ]);

    // A Windows share with an account: the helper is given the account on standard input and
    // writes it where only root can read it; PortBee names no file for root to open (S-4b).
    const cifsPoint = path.join(dir, "mnt-helper-cifs");
    await mount.ensureMounted({
      type: "cifs",
      source: "//fs1/backups",
      mountPoint: cifsPoint,
      user: "CORP\\svc",
      password: "p@ss,word",
      version: "3.0",
      extra: "",
    });
    const call = fake.calls[1];
    assert.equal(call.args.at(-1), "--credentials-stdin");
    assert.doesNotMatch(
      call.args.join(" "),
      /credentials=|p@ss/,
      "no file and no password on the command line",
    );
    assert.match(
      call.args[7],
      /^uid=1001,gid=1001,file_mode=0600,dir_mode=0700,vers=3\.0,nosuid,nodev,noexec$/,
    );
    assert.equal(call.input, "username=svc\npassword=p@ss,word\ndomain=CORP\n");
    const left = await (await import("node:fs/promises")).readdir(path.join(dir, "data"));
    assert.deepEqual(
      left.filter((name) => name.endsWith(".cred")),
      [],
      "nothing written to data/",
    );
  } finally {
    process.env.PORTBEE_MOUNT_HELPER = path.join(dir, "no-helper");
  }
});

test("Sync with existing mounts: what needs no password first, the root password only for the rest", async () => {
  const fstab = [
    "//fs1/backups /mnt/backups cifs credentials=/root/.cred,_netdev 0 0",
    "nas:/export/pb /mnt/nas nfs defaults 0 0",
    "/dev/sda1 / ext4 defaults 0 1",
  ].join("\n");
  const mounted = "//fs1/backups /mnt/backups cifs rw 0 0\n";
  process.env.PORTBEE_NO_NEW_PRIVS = "0";
  const suCalls: string[] = [];
  mount.setSuForTests(async (password) => {
    suCalls.push(password);
    if (password !== "right-root-pass")
      return { code: 1, output: "Password: \r\nsu: Authentication failure\r\n" };
    await appendFile(mountsFile, "nas:/export/pb /mnt/nas nfs rw 0 0\n");
    return { code: 0, output: "Password: \r\n" };
  });
  try {
    // Nothing to do: every network share in fstab is mounted.
    await reset(`${mounted}nas:/export/pb /mnt/nas nfs rw 0 0\n`, fstab);
    const none = await mount.syncFstabMounts(null);
    assert.deepEqual(none.wanted, []);
    assert.equal(none.needsPassword, false);

    // Not root, no helper: asks for the password, and tries nothing without it.
    await reset(mounted, fstab);
    const first = await mount.syncFstabMounts(null);
    assert.deepEqual(first.wanted, [{ source: "nas:/export/pb", mountPoint: "/mnt/nas" }]);
    assert.equal(first.needsPassword, true);
    assert.equal(first.passwordPossible, true);
    assert.equal(suCalls.length, 0);

    await assert.rejects(mount.syncFstabMounts("wrong"), /root password is wrong/);
    // A line break would be typed into whatever asks next (a share's own password prompt).
    await assert.rejects(mount.syncFstabMounts("pass\nmore"), /control characters/);
    // One at a time: a second sync while one runs is refused, not run alongside it.
    const [one, two] = await Promise.allSettled([
      mount.syncFstabMounts("wrong"),
      mount.syncFstabMounts("wrong"),
    ]);
    assert.equal(one.status, "rejected");
    assert.match(String((two as PromiseRejectedResult).reason), /already running/);
    suCalls.splice(suCalls.indexOf("wrong") + 1);
    const done = await mount.syncFstabMounts("right-root-pass");
    assert.deepEqual(done.mounted, ["/mnt/nas"]);
    assert.deepEqual(done.left, []);
    assert.equal(JSON.stringify(done).includes("right-root-pass"), false, "never in the answer");
    assert.deepEqual(suCalls, ["wrong", "right-root-pass"]);

    // A service that can't become root: no password asked, and why.
    process.env.PORTBEE_NO_NEW_PRIVS = "1";
    await reset(mounted, fstab);
    const blocked = await mount.syncFstabMounts(null);
    assert.equal(blocked.needsPassword, false);
    assert.equal(blocked.passwordPossible, false);
    assert.match(blocked.passwordWhyNot!, /--allow-mount/);
    const before = suCalls.length;
    await mount.syncFstabMounts("right-root-pass");
    assert.equal(suCalls.length, before, "su isn't even tried");
    process.env.PORTBEE_NO_NEW_PRIVS = "0";

    // With the share helper: mounted through it, no password.
    const helper = path.join(dir, "portbee-mount");
    await writeFile(helper, "#!/bin/sh\n");
    process.env.PORTBEE_MOUNT_HELPER = helper;
    const calls: string[][] = [];
    await reset(mounted, fstab, async (cmd, args) => {
      calls.push([cmd, ...args]);
      await appendFile(mountsFile, `nas:/export/pb ${args.at(-1)} nfs rw 0 0\n`);
      return { code: 0, stdout: "", stderr: "" };
    });
    const viaHelper = await mount.syncFstabMounts(null);
    assert.deepEqual(viaHelper.mounted, ["/mnt/nas"]);
    assert.deepEqual(calls, [["sudo", "-n", helper, "--fstab", "/mnt/nas"]]);
    process.env.PORTBEE_MOUNT_HELPER = path.join(dir, "no-helper");

    // Guessing is stopped after 5 wrong passwords.
    await reset(mounted, fstab);
    for (let i = 0; i < 4; i++) await assert.rejects(mount.syncFstabMounts("guess"), /wrong/);
    await assert.rejects(mount.syncFstabMounts("guess"), /wrong/);
    await assert.rejects(mount.syncFstabMounts("right-root-pass"), /Too many wrong root passwords/);
  } finally {
    mount.setSuForTests(null);
    delete process.env.PORTBEE_NO_NEW_PRIVS;
    await reset("", null);
  }
});

test("Sync again after a sync: the state of every share; a share asking for its own password stops at once", async () => {
  const share = path.join(dir, "share-a");
  await mkdir(share, { recursive: true });
  const fstab = `//fs1/a ${share} cifs credentials=/root/.cred 0 0\n//fs1/b /mnt/b cifs defaults 0 0\n`;
  process.env.PORTBEE_NO_NEW_PRIVS = "0";
  // su succeeds, then mount.cifs asks for the password of //fs1/b (no credentials in fstab).
  mount.setSuForTests((password) =>
    mount.suWithPassword(
      password,
      `printf 'Password: '; read p; echo; printf 'Password for root@//fs1/b: '; sleep 30`,
    ),
  );
  try {
    await reset(`//fs1/a ${share} cifs rw 0 0\n`, fstab);
    const started = Date.now();
    const result = await mount.syncFstabMounts("right-root-pass");
    assert.ok(Date.now() - started < 10_000, "stopped at once, not after the 45 s time-out");
    assert.deepEqual(
      result.left.map((entry) => entry.mountPoint),
      ["/mnt/b"],
    );
    assert.match(result.left[0].reason ?? "", /share's own password.*credentials=/);
    assert.deepEqual(
      result.shares.map((s) => [s.mountPoint, s.mounted, s.writable]),
      [
        [share, true, true],
        ["/mnt/b", false, null],
      ],
    );
    assert.deepEqual(result.cantWrite, []);

    // Pressed again once everything is mounted: says so, and lists them.
    await reset(`//fs1/a ${share} cifs rw 0 0\n//fs1/b /mnt/b cifs rw 0 0\n`, fstab);
    const again = await mount.syncFstabMounts(null);
    assert.deepEqual(again.wanted, []);
    assert.deepEqual(
      again.shares.map((s) => s.mounted),
      [true, true],
    );
  } finally {
    mount.setSuForTests(null);
    delete process.env.PORTBEE_NO_NEW_PRIVS;
    await reset("", null);
  }
});
