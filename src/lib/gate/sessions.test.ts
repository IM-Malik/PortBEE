import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

process.chdir(await mkdtemp(path.join(tmpdir(), "sessions-")));
process.env.GATE_SECRET = "test-secret-test-secret";
process.env.GATE_USER = "owner1";
process.env.GATE_PASSWORD = "owner-password-1";
const session = await import("./session.server.ts");
const { LoginThrottle, throttleKeys } = await import("./throttle.ts");

test("sign-out ends every session of that person, not just one browser (S-6)", async () => {
  await session.listUsers(); // makes the owner from GATE_USER
  const laptop = await session.sessionCookieFor("owner1");
  const copied = laptop; // the same cookie, copied to another machine
  assert.equal(await session.userForCookie(laptop), "owner1");
  await session.endSessions("owner1");
  assert.equal(await session.userForCookie(laptop), null, "signed out");
  assert.equal(await session.userForCookie(copied), null, "and so is the copy");
  assert.equal(
    await session.userForCookie(await session.sessionCookieFor("owner1")),
    "owner1",
    "a new sign-in works",
  );
});

test("removing a person ends their sessions (S-6)", async () => {
  await session.addUser("sara", "sara-password-1", "admin");
  const cookie = await session.sessionCookieFor("sara");
  assert.equal(await session.userForCookie(cookie), "sara");
  await session.removeUser("owner1", "sara");
  assert.equal(await session.userForCookie(cookie), null);
});

test("names from the directory or SSO are checked (S-11); reserved local names are refused", async () => {
  assert.match(session.externalNameProblem("__proto__") ?? "", /can't use/);
  assert.match(session.externalNameProblem("CONSTRUCTOR") ?? "", /can't use/);
  assert.match(session.externalNameProblem("bad\u0007name") ?? "", /control characters/);
  assert.match(session.externalNameProblem("x".repeat(101)) ?? "", /too long/);
  assert.equal(session.externalNameProblem("malik@corp.example"), null);
  assert.deepEqual(await session.rememberExternal("__proto__", "viewer", "sso"), {
    error: "The sign-in provider sent a username PortBee can't use.",
  });
  await assert.rejects(session.addUser("__proto__", "some-password-1"), /can't be a username/);
});

test("someone guessing a name can't lock its owner out from an address they used before (S-7)", () => {
  const throttle = new LoginThrottle({ limit: 3, windowMs: 60_000 });
  // The owner signed in from their own machine once.
  throttle.rememberAddress("owner1", "10.0.0.5");
  // Someone else fails three times from elsewhere: that address and that name are now blocked…
  for (let i = 0; i < 3; i++) throttle.fail(throttleKeys("owner1", "10.9.9.9"));
  assert.ok(throttle.waitSeconds(throttleKeys("owner1", "10.9.9.9")) > 0);
  assert.ok(
    throttle.waitSeconds(throttleKeys("owner1", "10.0.0.66")) > 0,
    "a new address is still held back",
  );
  // …but from the owner's known address, only that address's own failures count.
  const keys = throttleKeys("owner1", "10.0.0.5");
  assert.equal(throttle.knownAddress("owner1", "10.0.0.5"), true);
  assert.equal(throttle.waitSeconds(keys.filter((key) => !key.startsWith("user:"))), 0);
});
