import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

delete process.env.GATE_SECRET;
const dir = await mkdtemp(path.join(tmpdir(), "secret-"));
process.chdir(dir);
const { makeSession, readSession } = await import("./session.server.ts");

test("without GATE_SECRET the server makes and keeps its own key", async () => {
  const cookie = makeSession("malik");
  assert.equal(readSession(cookie), "malik");
  const file = path.join(dir, "data", "session-secret");
  assert.match((await readFile(file, "utf8")).trim(), /^[0-9a-f]{64}$/);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
});
