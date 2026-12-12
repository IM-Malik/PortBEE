import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

process.chdir(await mkdtemp(path.join(tmpdir(), "my-logins-")));
const logins = await import("./my-logins.server.ts");
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

test("each person's login is theirs alone, per button, and encrypted on disk", async () => {
  await logins.rememberMyLogin("malik", A, { username: "malik-sw", password: "malik-secret" });
  await logins.rememberMyLogin("sara", A, { username: "sara-sw", password: "sara-secret" });
  assert.deepEqual(await logins.myLogin("malik", A), {
    username: "malik-sw",
    password: "malik-secret",
  });
  assert.deepEqual(await logins.myLogin("sara", A), {
    username: "sara-sw",
    password: "sara-secret",
  });
  assert.equal(await logins.myLogin("sara", B), null, "saved per button");
  assert.equal(await logins.myLogin("omar", A), null);
  assert.deepEqual(await logins.myLoginNames("sara"), { [A]: "sara-sw" });
  const disk = await readFile(path.join(process.cwd(), "data", "button-logins.json"), "utf8");
  assert.doesNotMatch(disk, /malik-secret|sara-secret/);
});

test("a new username with no password keeps the saved password; a first save needs one", async () => {
  await logins.rememberMyLogin("malik", A, { username: "malik-admin", password: "" });
  assert.deepEqual(await logins.myLogin("malik", A), {
    username: "malik-admin",
    password: "malik-secret",
  });
  await assert.rejects(
    logins.rememberMyLogin("omar", A, { username: "omar", password: "" }),
    /password/,
  );
  await assert.rejects(
    logins.rememberMyLogin("omar", A, { username: " ", password: "x" }),
    /username/,
  );
});

test("forgetting: one's own, a deleted button's, a deleted user's", async () => {
  await logins.rememberMyLogin("malik", B, { username: "m", password: "p" });
  await logins.forgetMyLogin("malik", A);
  assert.equal(await logins.myLogin("malik", A), null);
  assert.ok(await logins.myLogin("sara", A), "others keep theirs");
  await logins.forgetButton(A);
  assert.equal(await logins.myLogin("sara", A), null);
  assert.ok(await logins.myLogin("malik", B));
  await logins.forgetUser("malik");
  assert.equal(await logins.myLogin("malik", B), null);
});

test("saves at the same moment don't lose each other", async () => {
  await Promise.all(
    ["u1", "u2", "u3", "u4"].map((user) =>
      logins.rememberMyLogin(user, A, { username: user, password: `${user}-pw` }),
    ),
  );
  for (const user of ["u1", "u2", "u3", "u4"])
    assert.equal((await logins.myLogin(user, A))?.password, `${user}-pw`);
});
