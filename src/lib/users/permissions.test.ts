import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

process.env.GATE_SECRET = "test-secret-test-secret";
process.env.GATE_USER = "owner";
process.env.GATE_PASSWORD = "owner-password-1";
process.chdir(await mkdtemp(path.join(tmpdir(), "perms-")));

const P = await import("./permissions.ts");
const roles = await import("./roles.server.ts");
const { addUser, listUsers, permissionsFor, setUserRole } =
  await import("../gate/session.server.ts");
const { installLicense, removeLicense, setPublicKeyForTests } =
  await import("../license/store.server.ts");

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

test("levels: areas skip levels they don't have", () => {
  assert.equal(P.fit("ping", "view"), "none", "a ping has nothing to view without running it");
  assert.equal(P.fit("ping", "manage"), "use");
  assert.equal(P.fit("audit", "manage"), "view");
  assert.equal(P.fit("ipam", "use"), "use");
  assert.equal(P.fit("devices", "use"), "view");
  assert.equal(P.ADMIN_PERMISSIONS.ping, "use");
  assert.equal(P.ADMIN_PERMISSIONS.ipam, "manage");
  assert.equal(P.ADMIN_PERMISSIONS.audit, "view");
  assert.ok(P.allows(P.ADMIN_PERMISSIONS, "renewals", "view"));
  assert.ok(!P.allows(P.VIEWER_PERMISSIONS, "renewals", "manage"));
  assert.ok(
    P.allows(P.VIEWER_PERMISSIONS, "buttons", "use"),
    "read-only still presses buttons, as before",
  );
  assert.equal(P.VIEWER_PERMISSIONS.audit, "none");
});

test("tidy fills new areas with none and fixes impossible levels", () => {
  const perms = P.tidy({ renewals: "manage", ping: "view", bogus: "manage", ipam: "superuser" });
  assert.equal(perms.renewals, "manage");
  assert.equal(perms.ping, "none");
  assert.equal(perms.ipam, "none");
  assert.equal(perms.devices, "none");
  assert.equal(Object.keys(perms).length, P.AREAS.length);
});

test("covers: nobody hands out more than they have", () => {
  const certsAdmin = { ...P.everywhere("none"), renewals: "manage" as const };
  assert.ok(P.covers(P.ADMIN_PERMISSIONS, certsAdmin));
  assert.ok(!P.covers(certsAdmin, P.VIEWER_PERMISSIONS));
  assert.ok(P.covers(certsAdmin, { ...P.everywhere("none"), renewals: "view" }));
});

test("custom roles: stored, named, given, and refused while in use", async () => {
  const certs = await roles.addRole({
    name: "  Licensing   team ",
    description: "Certs only",
    permissions: { renewals: "manage" },
  });
  assert.equal(certs.name, "Licensing team");
  assert.equal(certs.permissions.renewals, "manage");
  assert.equal(certs.permissions.ipam, "none");
  await assert.rejects(
    roles.addRole({ name: "licensing TEAM", description: "", permissions: {} }),
    /already a role/,
  );
  await assert.rejects(
    roles.addRole({ name: "Admin", description: "", permissions: {} }),
    /built-in/,
  );
  assert.equal(await roles.roleName(certs.id), "Licensing team");

  // Custom roles need the license, like read-only.
  await assert.rejects(addUser("lina", "lina-password-1", certs.id), /PortBee Pro or Enterprise/);
  await installLicense(await proKey());
  await addUser("lina", "lina-password-1", certs.id);
  await assert.rejects(addUser("ghost", "ghost-password-1", "no-such-role"), /no longer exists/);
  const lina = await permissionsFor("lina");
  assert.equal(lina?.renewals, "manage");
  assert.equal(lina?.ipam, "none");
  assert.equal((await listUsers()).find((u) => u.username === "lina")?.roleName, "Licensing team");

  // Editing the role changes what its users may do at once.
  await roles.updateRole(certs.id, {
    name: "Licensing team",
    description: "",
    permissions: { renewals: "view", ipam: "use" },
  });
  assert.equal((await permissionsFor("lina"))?.renewals, "view");
  assert.equal((await permissionsFor("lina"))?.ipam, "use");

  await assert.rejects(roles.removeRole(certs.id, ["lina"]), /still given to lina/);
  await setUserRole("lina", "viewer");
  await roles.removeRole(certs.id, []);
  assert.equal((await roles.loadRoles()).length, 0);

  // When the license ends, the custom role stays in force: nothing more, nothing less.
  const again = await roles.addRole({
    name: "Certs",
    description: "",
    permissions: { renewals: "manage" },
  });
  await setUserRole("lina", again.id);
  await removeLicense();
  assert.equal((await permissionsFor("lina"))?.renewals, "manage");
  assert.equal((await permissionsFor("lina"))?.ipam, "none", "never promoted to admin");
  assert.equal((await permissionsFor("lina"))?.users, "none");
  assert.equal((await listUsers()).find((u) => u.username === "lina")?.role, again.id);
  assert.equal((await permissionsFor("owner"))?.users, "manage");
});

test("Updates & restart: the built-in admin has it; read-only and custom roles don't unless given", () => {
  assert.equal(P.ADMIN_PERMISSIONS.updates, "manage");
  assert.equal(P.VIEWER_PERMISSIONS.updates, "none");
  // A role saved before this area existed doesn't gain it.
  assert.equal(P.tidy({ ipam: "manage", users: "manage" }).updates, "none");
  // An admin-like role without updates, restart or stop.
  const almostAdmin = { ...P.everywhere("manage"), updates: "none" as const };
  assert.equal(P.allows(almostAdmin, "updates", "view"), false);
  assert.ok(P.covers(P.ADMIN_PERMISSIONS, almostAdmin), "an admin can make such a role");
  assert.equal(P.covers(almostAdmin, P.ADMIN_PERMISSIONS), false, "it can't make a full admin");
  assert.equal(P.fit("updates", "use"), "view", "Updates & restart has no Use level");
});
