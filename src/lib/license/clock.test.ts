import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { mock } from "node:test";
import { fileURLToPath } from "node:url";

process.chdir(await mkdtemp(path.join(tmpdir(), "clock-")));
const { getLicenseStatus, installLicense, setPublicKeyForTests } =
  await import("./store.server.ts");
const { resetClockGuardForTests } = await import("./clock.server.ts");

const DAY = 86_400_000;
const realNow = Date.now();
const script = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../scripts/license/license.mjs",
);

async function keyEnding(expires: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "keys-"));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  await writeFile(
    path.join(dir, "private.pem"),
    privateKey.export({ type: "pkcs8", format: "pem" }),
  );
  const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  await writeFile(path.join(dir, "public.pem"), publicPem);
  setPublicKeyForTests(publicPem);
  const out = execFileSync(
    process.execPath,
    [script, "issue", "--keys", dir, "--customer", "T", "--plan", "pro", "--expires", expires],
    { encoding: "utf8" },
  );
  return out.split("\n").find((line) => line.startsWith("PB1."))!;
}

const day = (offset: number) => new Date(realNow + offset * DAY).toISOString().slice(0, 10);

test("a clock turned back doesn't bring an expired key back", async (t) => {
  await installLicense(await keyEnding(day(10)));
  assert.equal((await getLicenseStatus()).state, "expiring");

  mock.timers.enable({ apis: ["Date"], now: realNow + 20 * DAY });
  t.after(() => mock.timers.reset());
  assert.equal((await getLicenseStatus()).state, "expired", "20 days later it has ended");

  // Someone sets the server's clock back to today.
  mock.timers.setTime(realNow);
  const back = await getLicenseStatus();
  assert.equal(back.state, "expired", "still expired");
  assert.ok(back.state === "expired" && back.clockBehind, "and says the clock is behind");

  // A restart doesn't forget: the time seen was written down.
  resetClockGuardForTests();
  assert.equal((await getLicenseStatus()).state, "expired");
});

test("a clock that was wrong in the future can't lock a customer out (L-1): files' times don't count, and the owner can say the clock is right", async (t) => {
  resetClockGuardForTests();
  await rm(path.join(process.cwd(), "data"), { recursive: true, force: true });
  await installLicense(await keyEnding(day(10)));
  // Data copied with its times kept (cp -a, going back with data) from a server whose clock was a
  // year ahead: those times no longer count.
  const future = new Date(realNow + 365 * DAY);
  await utimes(path.join(process.cwd(), "data", "license.key"), future, future);
  resetClockGuardForTests();
  assert.equal((await getLicenseStatus()).state, "expiring", "still licensed");

  // The clock itself was a year ahead for a while, and PortBee wrote that time down.
  mock.timers.enable({ apis: ["Date"], now: realNow + 365 * DAY });
  t.after(() => mock.timers.reset());
  resetClockGuardForTests();
  await getLicenseStatus();
  mock.timers.setTime(realNow); // corrected
  resetClockGuardForTests();
  assert.equal(
    (await getLicenseStatus()).state,
    "expired",
    "the time written down counts until the owner says otherwise",
  );
  // The owner: "The clock is right now".
  const { trustClockNow } = await import("./clock.server.ts");
  const reset = await trustClockNow();
  assert.ok(reset.was && Date.parse(reset.was) > realNow, "says what the time seen was");
  assert.equal((await getLicenseStatus()).state, "expiring", "licensed again");
  resetClockGuardForTests();
  assert.equal((await getLicenseStatus()).state, "expiring", "and it stays so after a restart");
});

test("small differences (time zones, NTP fixes) change nothing", async (t) => {
  resetClockGuardForTests();
  await rm(path.join(process.cwd(), "data"), { recursive: true, force: true });
  await installLicense(await keyEnding(day(10)));
  mock.timers.enable({ apis: ["Date"], now: realNow + DAY });
  t.after(() => mock.timers.reset());
  assert.equal((await getLicenseStatus()).state, "expiring");
  mock.timers.setTime(realNow); // a day back
  const status = await getLicenseStatus();
  assert.equal(status.state, "expiring");
  assert.equal(status.state === "expiring" ? status.clockBehind : "x", undefined, "no notice");
});
