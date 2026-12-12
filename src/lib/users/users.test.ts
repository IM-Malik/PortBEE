import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

process.env.GATE_SECRET = "test-secret-test-secret";
process.env.GATE_USER = "malik";
process.env.GATE_PASSWORD = "first-password-1";
const dir = await mkdtemp(path.join(tmpdir(), "users-"));
process.chdir(dir);
const { addUser, listUsers, removeUser, setUserPassword, verifyUser } =
  await import("../gate/session.server.ts");

test("add, reset and remove users with the safety rules", async () => {
  assert.deepEqual(
    (await listUsers()).map((u) => u.username),
    ["malik"],
    "first user comes from GATE_USER",
  );

  await addUser("sara", "sara-password-1");
  assert.equal(await verifyUser("sara", "sara-password-1"), "sara");
  await assert.rejects(addUser("SARA", "another-password"), /already a user/);
  await assert.rejects(addUser("bad name", "another-password"), /Usernames are/);
  await assert.rejects(addUser("omar", "short"), /at least 10/);

  await setUserPassword("malik", "sara", "sara-new-password");
  assert.equal(await verifyUser("sara", "sara-password-1"), null);
  assert.equal(await verifyUser("sara", "sara-new-password"), "sara");
  await assert.rejects(
    setUserPassword("malik", "malik", "whatever-password", "wrong-current"),
    /current password is wrong/,
  );
  // An admin can't take over the owner by resetting the owner's password (audit S-1).
  await addUser("ali", "ali-password-11", "admin");
  await assert.rejects(
    setUserPassword("ali", "malik", "taken-over-pass1"),
    /Only the owner can change the owner's password/,
  );
  assert.equal(await verifyUser("malik", "taken-over-pass1"), null);
  await setUserPassword("malik", "ali", "ali-new-password1");
  await removeUser("malik", "ali");

  await assert.rejects(removeUser("malik", "malik"), /cannot remove yourself/);
  await removeUser("malik", "sara");
  assert.equal(await verifyUser("sara", "sara-new-password"), null);
  await assert.rejects(removeUser("sara", "malik"), /owner account cannot be removed/);

  const file = path.join(dir, "data", "users.json");
  assert.equal((await stat(file)).mode & 0o777, 0o600, "users file is private");
  assert.doesNotMatch(await readFile(file, "utf8"), /first-password-1/, "only hashes are stored");
});
