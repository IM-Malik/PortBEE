import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

process.env.GATE_SECRET = "test-secret-test-secret";
delete process.env.GATE_USER;
delete process.env.GATE_PASSWORD;
const dir = await mkdtemp(path.join(tmpdir(), "setup-"));
process.chdir(dir);
const { addUser, completeSetup, listUsers, removeUser, setupNeeded, verifyUser } =
  await import("../gate/session.server.ts");

const codeFile = path.join(dir, "data", "setup-code.txt");

test("fresh install: setup code, owner account, then setup is closed", async () => {
  const quiet = console.log;
  console.log = () => undefined;
  assert.equal(await setupNeeded(), true);
  console.log = quiet;
  const code = (await readFile(codeFile, "utf8")).trim();
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal((await stat(codeFile)).mode & 0o777, 0o600);
  assert.equal(await setupNeeded(), true, "same code is kept while setup is open");
  assert.equal((await readFile(codeFile, "utf8")).trim(), code);

  await assert.rejects(
    completeSetup("AAAA-AAAA", "malik", "owner-password-1", "1.2.3.4"),
    /setup code is wrong/,
  );
  await assert.rejects(completeSetup(code, "malik", "short", "1.2.3.4"), /at least 10/);

  // Lower case and no dash still match.
  assert.equal(
    await completeSetup(
      code.toLowerCase().replace("-", ""),
      "malik",
      "owner-password-1",
      "1.2.3.4",
    ),
    "malik",
  );
  assert.equal(await verifyUser("malik", "owner-password-1"), "malik");
  assert.equal(await setupNeeded(), false);
  await assert.rejects(stat(codeFile), "code file is deleted after setup");
  await assert.rejects(
    completeSetup(code, "intruder", "intruder-pass-1", "5.6.7.8"),
    /already done/,
  );

  await addUser("sara", "sara-password-1");
  const users = await listUsers();
  assert.deepEqual(
    users.map((u) => [u.username, u.owner]),
    [
      ["malik", true],
      ["sara", false],
    ],
  );
  await assert.rejects(removeUser("sara", "malik"), /owner account cannot be removed/);
});

test("guessing the code is slowed down", async () => {
  process.chdir(await mkdtemp(path.join(tmpdir(), "setup-guess-")));
  const quiet = console.log;
  console.log = () => undefined;
  assert.equal(await setupNeeded(), true);
  console.log = quiet;
  const code = (await readFile(path.join(process.cwd(), "data", "setup-code.txt"), "utf8")).trim();
  for (let i = 0; i < 8; i++) {
    await assert.rejects(
      completeSetup("BBBB-BBBB", "x", "xxxxxxxxxx", "9.9.9.9"),
      /setup code is wrong/,
    );
  }
  // Locked out now, even with the right code, from that address.
  await assert.rejects(completeSetup(code, "x", "xxxxxxxxxx", "9.9.9.9"), /Too many wrong codes/);
});
