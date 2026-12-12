import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const { startFakeDirectory } = (await import("../../../scripts/fake-directory.mjs")) as unknown as {
  startFakeDirectory: (options: { port: number }) => Promise<{ close: () => void }>;
};

process.env.GATE_SECRET = "test-secret-test-secret";
process.env.GATE_USER = "malik";
process.env.GATE_PASSWORD = "owner-password-1";
const dir = await mkdtemp(path.join(tmpdir(), "directory-"));
process.chdir(dir);
const fake = await startFakeDirectory({ port: 33890 });

const { escapeFilter, ldapAuthenticate, ldapFindGroups, ldapLookupUser, sameDn } =
  await import("./ldap.server.ts");
const { saveLdap } = await import("./settings.server.ts");
const { listUsers, setUserPassword, setUserRole, verifyAccount } =
  await import("../gate/session.server.ts");
const { installLicense, removeLicense, setPublicKeyForTests } =
  await import("../license/store.server.ts");
const { DEFAULT_LDAP } = await import("./types.ts");
const { loadGroupRoles, saveGroupRoles } = await import("../users/group-roles.server.ts");
type Row = import("../users/group-roles.ts").GroupRole;
const setRows = (rows: Row[]) => saveGroupRoles(rows, () => true);
await setRows([
  {
    group: "CN=portbee-admins, OU=groups, DC=corp, DC=local",
    label: "",
    role: "admin",
    source: "directory",
  },
  { group: "cn=helpdesk,ou=groups,dc=corp,dc=local", label: "", role: "viewer", source: "both" },
]);

const settings = {
  ...DEFAULT_LDAP,
  enabled: true,
  url: "ldap://127.0.0.1:33890",
  startTls: false,
  bindDn: "cn=svc-portbee,ou=svc,dc=corp,dc=local",
  baseDn: "dc=corp,dc=local",
  nested: true,
};

const script = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../scripts/license/license.mjs",
);
async function license(plan: "pro" | "enterprise") {
  const keys = await mkdtemp(path.join(tmpdir(), "keys-"));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  await writeFile(
    path.join(keys, "private.pem"),
    privateKey.export({ type: "pkcs8", format: "pem" }),
  );
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
  await writeFile(path.join(keys, "public.pem"), pem);
  setPublicKeyForTests(pem);
  const out = execFileSync(
    process.execPath,
    [script, "issue", "--keys", keys, "--customer", "T", "--plan", plan, "--expires", "2099-01-01"],
    { encoding: "utf8" },
  );
  await installLicense(out.split("\n").find((line) => line.startsWith("PB1."))!);
}

test("filter escaping and DN matching", () => {
  assert.equal(escapeFilter("a*b(c)\\"), "a\\2ab\\28c\\29\\5c");
  assert.ok(sameDn("CN=A, OU=B,DC=c", "cn=a,ou=b,dc=C"));
});

test("checks password and groups against the directory", async () => {
  const steps: string[] = [];
  const sara = await ldapAuthenticate(settings, "svc-pass", "sara", "sara-ad-pass", (step) =>
    steps.push(step.text),
  );
  assert.deepEqual(sara.ok && [sara.username, sara.role], ["sara", "admin"]);
  assert.ok(steps.some((text) => text.startsWith("Found cn=Sara Ali")));
  const omar = await ldapAuthenticate(settings, "svc-pass", "omar", "omar-ad-pass");
  assert.equal(omar.ok && omar.role, "viewer");
  const zaid = await ldapAuthenticate(settings, "svc-pass", "zaid", "zaid-ad-pass");
  assert.equal(!zaid.ok && zaid.reason, "group");
  assert.equal((await ldapAuthenticate(settings, "svc-pass", "sara", "wrong")).ok, false);
  const empty = await ldapAuthenticate(settings, "svc-pass", "sara", "");
  assert.equal(
    !empty.ok && empty.reason,
    "password",
    "an empty password is never sent (anonymous bind)",
  );
  const injected = await ldapAuthenticate(settings, "svc-pass", "*", "x");
  assert.equal(!injected.ok && injected.reason, "unknown", "a * cannot match every user");
  const badService = await ldapAuthenticate(settings, "nope", "sara", "sara-ad-pass");
  assert.equal(!badService.ok && badService.reason, "error");
  const down = await ldapAuthenticate(
    { ...settings, url: "ldap://127.0.0.1:33899" },
    "svc-pass",
    "sara",
    "sara-ad-pass",
  );
  assert.equal(!down.ok && down.reason, "error");
});

test("Find group lists directory groups by name, and a user's groups are looked up without a password", async () => {
  const all = await ldapFindGroups(settings, "svc-pass", "");
  assert.deepEqual(all.ok && all.groups.map((group) => group.name), [
    "helpdesk",
    "network-team",
    "portbee-admins",
  ]);
  const some = await ldapFindGroups(settings, "svc-pass", "PORTBEE");
  assert.deepEqual(some.ok && some.groups.map((group) => [group.dn, group.description]), [
    ["cn=portbee-admins,ou=groups,dc=corp,dc=local", "PortBee admins"],
  ]);
  // Filter characters are escaped, so they can't widen the search.
  const star = await ldapFindGroups(settings, "svc-pass", "*)(cn=*");
  assert.deepEqual(star.ok && star.groups, []);
  const refused = await ldapFindGroups(settings, "wrong", "");
  assert.equal(refused.ok, false);

  const sara = await ldapLookupUser(settings, "svc-pass", "sara");
  assert.deepEqual(sara.ok && sara.groups, ["cn=portbee-admins,ou=groups,dc=corp,dc=local"]);
  const nobody = await ldapLookupUser(settings, "svc-pass", "nobody");
  assert.equal(!nobody.ok && nobody.message, "No directory user is called nobody.");
});

test("settings refuse unsafe or incomplete setups and keep the password encrypted", async () => {
  const { hasBindPassword: _ignored, ...plain } = settings;
  await assert.rejects(
    saveLdap({ ...plain, url: "ldap://dc1:389", startTls: false }, "svc-pass"),
    /clear text/,
  );
  const rows = await loadGroupRoles();
  await setRows(rows.filter((row) => row.source === "sso"));
  await assert.rejects(saveLdap(plain, "svc-pass"), /at least one directory group/);
  await setRows(rows);
  // The test directory has no TLS; saving it disabled is allowed, then switched on below for sign-in tests.
  await saveLdap({ ...plain, enabled: false }, "svc-pass");
  assert.doesNotMatch(
    await readFile(path.join(dir, "data", "auth-settings.json"), "utf8"),
    /svc-pass/,
  );
});

test("signing in through the directory needs Enterprise, makes a directory user, and keeps local accounts first", async () => {
  // Save as enabled without TLS by writing the settings directly (test directory only).
  const file = path.join(dir, "data", "auth-settings.json");
  const stored = JSON.parse(await readFile(file, "utf8"));
  stored.ldap.enabled = true;
  await writeFile(file, JSON.stringify(stored));

  const noLicense = await verifyAccount("sara", "sara-ad-pass");
  assert.match(
    "error" in noLicense ? noLicense.error : "",
    /Directory sign-in is turned off because this PortBee's license has ended/,
    "set up but not licensed: says why",
  );
  await license("pro");
  assert.ok(
    "error" in (await verifyAccount("sara", "sara-ad-pass")),
    "Pro does not include the directory",
  );
  await license("enterprise");

  const ok = await verifyAccount("sara", "sara-ad-pass");
  assert.deepEqual(ok, { username: "sara", via: "directory" });
  const omar = await verifyAccount("omar", "omar-ad-pass");
  assert.ok("username" in omar);
  const zaid = await verifyAccount("zaid", "zaid-ad-pass");
  assert.match("error" in zaid ? zaid.error : "", /not allowed to use PortBee/);
  assert.ok("error" in (await verifyAccount("sara", "wrong")));

  const users = await listUsers();
  assert.deepEqual(
    users.map((u) => [u.username, u.role, u.source]),
    [
      ["malik", "owner", "local"],
      ["sara", "admin", "directory"],
      ["omar", "viewer", "directory"],
    ],
  );
  await assert.rejects(setUserRole("sara", "viewer"), /groups at sign-in/);
  await assert.rejects(
    setUserPassword("malik", "sara", "something-long-1"),
    /changes the password there/,
  );

  // The local owner still signs in with the local password even with the directory on.
  assert.deepEqual(await verifyAccount("malik", "owner-password-1"), {
    username: "malik",
    via: "local",
  });

  // The license ends: directory users are told why, not that their password is wrong; the saved
  // roles stay as they were (omar stays read-only); local accounts still work.
  await removeLicense();
  for (const name of ["sara", "omar", "someone-unknown"]) {
    const lapsed = await verifyAccount(name, "anything");
    assert.match("error" in lapsed ? lapsed.error : "", /license has ended.*local account/, name);
  }
  assert.equal((await listUsers()).find((u) => u.username === "omar")?.role, "viewer");
  assert.deepEqual(await verifyAccount("malik", "owner-password-1"), {
    username: "malik",
    via: "local",
  });

  // Directory sign-in switched off on purpose: the usual answer.
  stored.ldap.enabled = false;
  await writeFile(file, JSON.stringify(stored));
  const off = await verifyAccount("sara", "sara-ad-pass");
  assert.equal("error" in off ? off.error : "", "Wrong username or password.");
});

test.after(() => fake.close());
