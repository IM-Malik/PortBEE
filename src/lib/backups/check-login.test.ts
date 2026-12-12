import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const { startFakeSwitch } = (await import("../../../scripts/fake-switch.mjs")) as unknown as {
  startFakeSwitch: (options: { port: number; host?: string }) => Promise<{ close: () => void }>;
};
process.chdir(await mkdtemp(path.join(tmpdir(), "check-login-")));
process.env.PORTBEE_SSH_PORT = "22991";
const { checkLogin } = await import("./run.server.ts");
const core = { ip: "127.0.0.1", name: "core-1", vendor: "cisco" as const };

test("Test sign-in does what a backup does: signs in, then reads the config", async (t) => {
  const fake = await startFakeSwitch({ port: 22991, host: "127.0.0.1" });
  t.after(() => fake.close());

  const ok = await checkLogin(core, { username: "backup", password: "backup-pass" });
  assert.equal(ok.ok, true, JSON.stringify(ok.steps));
  assert.match(ok.steps[0].text, /Signed in to core-1 \(127\.0\.0\.1\) as backup/);
  assert.match(ok.steps[1].text, /Can read the config \("sh run", \d+ lines\)/);

  // Signs in fine (Switch lookup would work), but lands in user mode: the config is refused.
  const user = await checkLogin(core, { username: "lowpriv", password: "lowpriv-pass" });
  assert.equal(user.ok, false);
  assert.equal(user.steps[0].ok, true);
  assert.match(user.steps[1].text, /lands in user mode \(.+>\).*privilege 15/);

  const wrong = await checkLogin(core, { username: "backup", password: "nope" });
  assert.equal(wrong.ok, false);
  assert.match(wrong.steps[0].text, /refused the login for backup/);
});
