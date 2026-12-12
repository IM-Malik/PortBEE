import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";

process.env.GATE_SECRET = "test-secret-test-secret";
const { checkPassword, hashPassword, makeSession, readSession } =
  await import("./session.server.ts");

test("password hashes verify and reject", async () => {
  const stored = await hashPassword("correct horse");
  assert.equal(await checkPassword("correct horse", stored), true);
  assert.equal(await checkPassword("wrong", stored), false);
  assert.equal(await checkPassword("x", "garbage"), false);
});

test("a session cookie round-trips and rejects tampering", () => {
  const cookie = makeSession("alice");
  assert.equal(readSession(cookie), "alice");
  const [payload, mac] = cookie.split(".");
  const forged = Buffer.from(JSON.stringify({ u: "admin", exp: Date.now() + 1e9 })).toString(
    "base64url",
  );
  assert.equal(readSession(`${forged}.${mac}`), null);
  assert.equal(readSession(`${payload}.${mac}x`), null);
  assert.equal(readSession(undefined), null);
});

// Every server function must check the sign-in, so a function added later cannot be forgotten.
test("every server function in src/lib is guarded", () => {
  const exempt = new Set([path.join("src", "lib", "gate", "functions.ts")]);
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/functions\.ts$/.test(name)) files.push(full);
    }
  };
  walk(path.join("src", "lib"));
  const problems: string[] = [];
  for (const file of files) {
    if (exempt.has(file)) continue;
    const text = readFileSync(file, "utf8");
    const fns = (text.match(/createServerFn\(/g) ?? []).length;
    const guards = (text.match(/await require(User|Admin|Owner|Area)\(/g) ?? []).length;
    if (guards < fns) problems.push(`${file}: ${fns} server functions, ${guards} guards`);
  }
  assert.deepEqual(problems, []);
});
