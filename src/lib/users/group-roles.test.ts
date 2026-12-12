import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Groups and roles: one ordered table for directory and SSO groups, moved over from the old settings.
const dir = await mkdtemp(path.join(tmpdir(), "group-roles-"));
process.chdir(dir);
await mkdir("data");

const NETOPS = "11111111-1111-4111-8111-111111111111";
const CERTS = "22222222-2222-4222-8222-222222222222";
// The settings as they were: admin and read-only groups per method, and groups on each custom role.
await writeFile(
  path.join("data", "auth-settings.json"),
  JSON.stringify({
    ldap: {
      enabled: false,
      url: "ldaps://dc1:636",
      adminGroups: ["CN=Admins,DC=corp"],
      viewerGroups: ["CN=Helpdesk,DC=corp"],
    },
    sso: { enabled: false, adminGroups: ["g-admins"], viewerGroups: ["g-staff"] },
  }),
);
await writeFile(
  path.join("data", "roles.json"),
  JSON.stringify([
    {
      id: NETOPS,
      name: "NetOps",
      description: "",
      permissions: { ipam: "manage" },
      groups: ["netops"],
    },
    {
      id: CERTS,
      name: "Certs",
      description: "",
      permissions: {},
      groups: ["CN=Certs,DC=corp", "certs"],
    },
  ]),
);

const groups = await import("./group-roles.server.ts");
const { matchGroups } = await import("./group-roles.ts");
const roles = await import("./roles.server.ts");
const { loadLdap } = await import("../directory/settings.server.ts");
const { loadSso } = await import("../sso/settings.server.ts");
const { sameDn } = await import("../directory/ldap.server.ts");
const caseless = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

test("a DN is a directory group; anything else is an SSO group", async () => {
  const { sourceOf } = await import("./group-roles.ts");
  assert.equal(sourceOf("CN=PortBee Admins,OU=Groups,DC=corp,DC=local"), "directory");
  assert.equal(sourceOf(" cn=helpdesk,dc=corp"), "directory");
  assert.equal(sourceOf(NETOPS), "sso");
  assert.equal(sourceOf("Network Team"), "sso");
  assert.equal(sourceOf(""), "sso");
});

test("the old settings move into the table in the order that decided before", async () => {
  const rows = await groups.loadGroupRoles();
  assert.deepEqual(
    rows.map((row) => [row.group, row.role, row.source]),
    [
      ["CN=Admins,DC=corp", "admin", "directory"],
      ["g-admins", "admin", "sso"],
      ["netops", NETOPS, "both"],
      ["CN=Certs,DC=corp", CERTS, "both"],
      ["certs", CERTS, "both"],
      ["CN=Helpdesk,DC=corp", "viewer", "directory"],
      ["g-staff", "viewer", "sso"],
    ],
  );
  const stored = JSON.parse(await readFile(path.join("data", "auth-settings.json"), "utf8"));
  assert.equal(stored.groupRoles.length, 7, "saved, so it is moved only once");
  // The old fields are no longer part of the settings.
  assert.equal("adminGroups" in (await loadLdap()), false);
  assert.equal("viewerGroups" in (await loadSso()), false);
  // Everyone keeps the role they had.
  assert.equal(
    await groups.roleFromGroups(["cn=admins, dc=corp", "netops"], "directory", sameDn),
    "admin",
  );
  assert.equal(await groups.roleFromGroups(["netops", "g-staff"], "sso", caseless), NETOPS);
  assert.equal(await groups.roleFromGroups(["G-STAFF"], "sso", caseless), "viewer");
  assert.equal(
    await groups.roleFromGroups(["g-staff"], "directory", sameDn),
    null,
    "SSO rows only for SSO",
  );
  assert.equal(await groups.roleFromGroups(["visitors"], "sso", caseless), null);
});

test("the top row wins, so any role, custom too, can come before admin", async () => {
  const rows = await groups.loadGroupRoles();
  // Move NetOps to the top: someone in both NetOps and Admins now gets NetOps.
  const netops = rows.find((row) => row.role === NETOPS)!;
  await groups.saveGroupRoles([netops, ...rows.filter((row) => row !== netops)], () => true);
  assert.equal(
    await groups.roleFromGroups(["CN=Admins,DC=corp", "netops"], "directory", sameDn),
    NETOPS,
  );
  const found = matchGroups(await groups.loadGroupRoles(), "sso", ["g-staff", "certs"], caseless);
  assert.equal(found?.row.role, CERTS);
  assert.equal(found?.index, 4);
});

test("the table refuses the owner role, unknown roles and a group listed twice", async () => {
  const row = { group: "x", label: "", role: "admin", source: "both" as const };
  await assert.rejects(
    groups.saveGroupRoles([{ ...row, role: "owner" }], () => true),
    /owner/,
  );
  await assert.rejects(
    groups.saveGroupRoles([{ ...row, role: "gone" }], (r) => r !== "gone"),
    /no longer exists/,
  );
  await assert.rejects(
    groups.saveGroupRoles([row, { ...row, group: " X ", role: "viewer" }], () => true),
    /listed twice/,
  );
  // The same group for directory and for SSO is two rows, which is fine; empty rows are dropped.
  const saved = await groups.saveGroupRoles(
    [row, { ...row, source: "sso" }, { ...row, group: "  " }],
    () => true,
  );
  assert.equal(saved.length, 2);
});

test("a role a group gets can't be removed; a removed role's row is skipped", async () => {
  await groups.saveGroupRoles(
    [
      { group: "netops", label: "Network team", role: NETOPS, source: "both" },
      { group: "staff", label: "", role: "viewer", source: "both" },
    ],
    () => true,
  );
  await assert.rejects(roles.removeRole(NETOPS, []), /Network team.*Groups and roles/);
  // Written by hand (or by an older version): a row for a role that no longer exists.
  await roles.removeRole(CERTS, []);
  await groups.saveGroupRoles(
    [
      { group: "staff", label: "", role: CERTS, source: "both" },
      { group: "staff", label: "", role: "viewer", source: "sso" },
    ],
    () => true,
  );
  assert.equal(await groups.roleFromGroups(["staff"], "sso", caseless), "viewer");
  assert.equal(await groups.roleFromGroups(["staff"], "directory", sameDn), null);
});

test("someone with less access can't reorder or remove rows to reach a higher role", async () => {
  const { raisedBy } = await import("./group-roles.ts");
  type Row = import("./group-roles.ts").GroupRole;
  const r = (group: string, role: string): Row => ({ group, label: "", role, source: "sso" });
  const helpdesk = r("g-helpdesk", "helpdesk");
  const admins = r("g-admins", "admin");
  const viewers = r("g-viewers", "viewer");
  const before = [helpdesk, admins, viewers];
  const beyond = (role: string) => role === "admin";
  // Moving the helpdesk row below the admin row, or removing it: its members would become admins.
  assert.deepEqual(raisedBy(before, [admins, helpdesk, viewers], beyond), {
    moved: helpdesk,
    above: admins,
  });
  assert.ok(raisedBy(before, [admins, viewers], beyond));
  // Changing its role is a remove and an add: refused too.
  assert.ok(raisedBy(before, [r("g-helpdesk", "viewer"), admins, viewers], beyond));
  // Safe: rows below the admin row, new rows above it, removing the admin row itself.
  assert.equal(raisedBy(before, [helpdesk, admins], beyond), null);
  assert.equal(raisedBy(before, [helpdesk, admins, r("g-new", "viewer")], beyond), null);
  assert.equal(raisedBy(before, [r("g-new", "viewer"), helpdesk, admins, viewers], beyond), null);
  assert.equal(raisedBy(before, [helpdesk, viewers], beyond), null);
  // Someone who covers every role may change anything.
  assert.equal(
    raisedBy(before, [viewers, admins], () => false),
    null,
  );
});
