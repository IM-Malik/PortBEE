import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

process.env.GATE_SECRET = "test-secret-test-secret";
process.env.GATE_USER = "malik";
process.env.GATE_PASSWORD = "owner-password-1";
process.chdir(await mkdtemp(path.join(tmpdir(), "roles-")));
const { addUser, listUsers, roleFor, setUserRole } = await import("../gate/session.server.ts");
const { installLicense, removeLicense, setPublicKeyForTests } =
  await import("../license/store.server.ts");
const { audit, auditCsv, readAudit } = await import("../audit/log.server.ts");

const script = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../scripts/license/license.mjs",
);

async function proKey(): Promise<string> {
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
    [script, "issue", "--keys", dir, "--customer", "T", "--plan", "pro", "--expires", "2099-01-01"],
    { encoding: "utf8" },
  );
  return out.split("\n").find((line) => line.startsWith("PB1."))!;
}

test("roles need Pro; when the license ends, saved roles stay in force; owner never changes", async () => {
  await assert.rejects(
    addUser("sara", "sara-password-1", "viewer"),
    /need PortBee Pro or Enterprise/,
  );
  await addUser("sara", "sara-password-1");
  await assert.rejects(setUserRole("sara", "viewer"), /need PortBee Pro or Enterprise/);

  await installLicense(await proKey());
  await setUserRole("sara", "viewer");
  assert.equal(await roleFor("sara"), "viewer");
  assert.equal(await roleFor("malik"), "owner");
  await assert.rejects(setUserRole("malik", "viewer"), /owner is always an admin/);
  await addUser("omar", "omar-password-1", "viewer");
  assert.deepEqual(
    (await listUsers()).map((u) => [u.username, u.role]),
    [
      ["malik", "owner"],
      ["sara", "viewer"],
      ["omar", "viewer"],
    ],
  );

  await removeLicense();
  assert.equal(await roleFor("sara"), "viewer", "a lapsed license never promotes anyone to admin");
  assert.equal(await roleFor("malik"), "owner");
  assert.equal((await listUsers()).find((u) => u.username === "sara")?.role, "viewer");
  // Roles can't be given or changed until renewal, but nobody gains access either.
  await assert.rejects(setUserRole("sara", "admin"), /need PortBee Pro or Enterprise/);
});

test("audit log records in every edition, filters, and exports CSV", async () => {
  await audit("user.add", "before license", { user: "malik", address: "10.0.0.5" });
  assert.equal((await readAudit()).entries.length, 1, "recorded without a license (Community)");
  await rm(path.join(process.cwd(), "data", "audit.log"), { force: true });

  await installLicense(await proKey());
  await audit("user.add", "sara (admin)", { user: "malik", address: "10.0.0.5" });
  await audit("ipam.delete", '10.1.0.0/24, quoted "name"', { user: "sara", address: "10.0.0.6" });
  const all = await readAudit();
  assert.deepEqual(
    all.entries.map((e) => e.action),
    ["ipam.delete", "user.add"],
    "newest first",
  );
  assert.equal((await readAudit("sara (admin)")).entries.length, 1);
  assert.equal((await readAudit("10.0.0.6")).entries[0].user, "sara");
  const csv = await auditCsv();
  assert.match(csv, /^time,user,address,action,detail\n/);
  assert.match(csv, /"10\.1\.0\.0\/24, quoted ""name"""/);
  await removeLicense();
});
