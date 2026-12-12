import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Its own folder: PortBee remembers each device's SSH key in data/host-keys.json.
process.chdir(await mkdtemp(path.join(tmpdir(), "connect-")));

const { startFakeSwitch } = (await import("../../../scripts/fake-switch.mjs")) as unknown as {
  startFakeSwitch: (options: {
    port: number;
    host?: string;
    authDelayMs?: number;
  }) => Promise<{ close: () => void }>;
};
process.env.PORTBEE_SSH_PORT = "22993";
const { connectSwitch, loginTimeoutMs } = await import("./options.ts");

test("a slow sign-in (RADIUS first, then the local user) gets its own, longer wait", async (t) => {
  const fake = await startFakeSwitch({ port: 22993, host: "127.0.0.1", authDelayMs: 900 });
  t.after(() => fake.close());

  // Reaching the switch gets 400 ms, but the sign-in may take longer: it has its own 3 s.
  const conn = await connectSwitch("127.0.0.1", "backup", "backup-pass", 400, 3000);
  conn.end();

  // Slower than the sign-in wait: a clear message, not "did not answer".
  await assert.rejects(
    connectSwitch("127.0.0.1", "backup", "backup-pass", 400, 300),
    (err: Error) => {
      assert.match(
        err.message,
        /answered but took longer than 0 seconds to accept the sign-in.*RADIUS/,
      );
      assert.doesNotMatch(
        err.message,
        /timed out/i,
        "so the tools' own 'did not answer' wording doesn't catch it",
      );
      return true;
    },
  );
});

test("a switch that never answers still fails on the short wait", async () => {
  process.env.PORTBEE_SSH_PORT = "22994"; // nothing listens here: refused at once
  const started = Date.now();
  await assert.rejects(
    connectSwitch("127.0.0.1", "backup", "backup-pass", 400, 30_000),
    /ECONNREFUSED/,
  );
  assert.ok(Date.now() - started < 3000);
  process.env.PORTBEE_SSH_PORT = "22993";
});

test("the sign-in wait is 30 seconds unless PORTBEE_SSH_LOGIN_TIMEOUT says otherwise", () => {
  delete process.env.PORTBEE_SSH_LOGIN_TIMEOUT;
  assert.equal(loginTimeoutMs(), 30_000);
  process.env.PORTBEE_SSH_LOGIN_TIMEOUT = "45";
  assert.equal(loginTimeoutMs(), 45_000);
  process.env.PORTBEE_SSH_LOGIN_TIMEOUT = "nonsense";
  assert.equal(loginTimeoutMs(), 30_000);
  delete process.env.PORTBEE_SSH_LOGIN_TIMEOUT;
});

test("host keys: remembered on first connect; a different key is refused before the login is sent; trusting it lets tools connect again", async (t) => {
  process.env.PORTBEE_SSH_PORT = "22995";
  const fake = await startFakeSwitch({ port: 22995, host: "127.0.0.1" });
  t.after(() => fake.close());
  const keys = await import("./host-keys.server.ts");

  // First connection: the key is remembered (written just after the sign-in).
  (await connectSwitch("127.0.0.1", "backup", "backup-pass", 2000, 3000)).end();
  await new Promise((resolve) => setTimeout(resolve, 100));
  const first = (await keys.loadHostKeys())["127.0.0.1"];
  assert.match(first?.fingerprint ?? "", /^SHA256:/);

  // The device now shows another key (as if replaced, or something answering in its place).
  const { writeJsonFile } = await import("../files/json-file.server.ts");
  await writeJsonFile(path.join(process.cwd(), "data", "host-keys.json"), {
    "127.0.0.1": { fingerprint: "SHA256:the-old-switch", firstSeen: first!.firstSeen },
  });
  await assert.rejects(
    connectSwitch("127.0.0.1", "backup", "backup-pass", 2000, 3000),
    (err: Error) => {
      assert.equal(err.name, "HostKeyChangedError");
      assert.match(
        err.message,
        /SSH key of 127\.0\.0\.1 has changed.*didn't send the login.*"Trust the new key".*Devices page/,
      );
      return true;
    },
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(
    (await keys.loadHostKeys())["127.0.0.1"]?.changed?.fingerprint,
    first!.fingerprint,
    "the new key is noted for the admin",
  );

  // An admin trusts it: the noted key becomes the device's key, and tools connect again.
  const trusted = await keys.trustNewKey("127.0.0.1");
  assert.deepEqual(trusted, { from: "SHA256:the-old-switch", to: first!.fingerprint });
  (await connectSwitch("127.0.0.1", "backup", "backup-pass", 2000, 3000)).end();
  process.env.PORTBEE_SSH_PORT = "22993";
});
