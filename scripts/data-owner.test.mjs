import assert from "node:assert/strict";
import { chownSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { chownCommand, foreignFiles, rootInUserFolder, userName } from "./data-owner.mjs";

const passwd = "root:x:0:0::/root:/bin/bash\nmalik:x:1000:1000::/home/malik:/bin/bash\n";

test("userName: from /etc/passwd, or the number", () => {
  assert.equal(userName(1000, passwd), "malik");
  assert.equal(userName(0, passwd), "root");
  assert.equal(userName(4242, passwd), "uid 4242");
});

test("chownCommand: quotes a path with spaces", () => {
  assert.equal(
    chownCommand("malik:", "/home/malik/PortBee/data"),
    "sudo chown -R malik: /home/malik/PortBee/data",
  );
  assert.equal(
    chownCommand("1000:1000", "/srv/My PortBee/data"),
    "sudo chown -R 1000:1000 '/srv/My PortBee/data'",
  );
});

const asRoot = process.getuid?.() === 0;

test(
  "rootInUserFolder: root in a normal user's folder is caught, unless allowed",
  { skip: !asRoot },
  () => {
    const folder = mkdtempSync(path.join(tmpdir(), "portbee-owner-"));
    try {
      // A root-owned folder (a server set up by root): fine.
      assert.equal(rootInUserFolder({ uid: 0, folder, env: {} }), null);
      // Not root: never caught.
      assert.equal(rootInUserFolder({ uid: 1000, folder, env: {} }), null);
      // The folder belongs to a user, no data yet: caught.
      chownSync(folder, 4321, 4321);
      assert.equal(rootInUserFolder({ uid: 0, folder, env: {} })?.uid, 4321);
      assert.equal(rootInUserFolder({ uid: 0, folder, env: { PORTBEE_ALLOW_ROOT: "1" } }), null);
      // The data folder decides once it exists (Docker: /opt/portbee is root's, data is portbee's).
      mkdirSync(path.join(folder, "data"));
      chownSync(path.join(folder, "data"), 4322, 4322);
      assert.equal(rootInUserFolder({ uid: 0, folder, env: {} })?.uid, 4322);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
);

test("foreignFiles: lists files of another user that can't be used", { skip: !asRoot }, () => {
  const folder = mkdtempSync(path.join(tmpdir(), "portbee-owner-"));
  const data = path.join(folder, "data");
  try {
    mkdirSync(path.join(data, "tls"), { recursive: true });
    for (const name of ["users.json", "storage.json", "tls/key.pem", "roles.json"])
      writeFileSync(path.join(data, name), "{}", { mode: 0o600 });
    for (const name of ["", "tls", "users.json", "storage.json", "tls/key.pem"])
      chownSync(path.join(data, name), 1000, 1000);
    // roles.json stays root's but is (in this pretend) usable: not listed. users.json is root's.
    chownSync(path.join(data, "users.json"), 0, 0);
    const blocked = new Set([path.join(data, "users.json")]);
    const access = (/** @type {string} */ file) => {
      if (blocked.has(file)) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    };
    assert.deepEqual(foreignFiles(data, { uid: 1000, access }), [path.join(data, "users.json")]);
    // Everything the user's own: nothing.
    chownSync(path.join(data, "users.json"), 1000, 1000);
    assert.deepEqual(foreignFiles(data, { uid: 1000, access }), []);
    // Root itself, or no data folder yet: nothing to check.
    assert.deepEqual(foreignFiles(data, { uid: 0, access }), []);
    assert.deepEqual(foreignFiles(path.join(folder, "none"), { uid: 1000, access }), []);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
