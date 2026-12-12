import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  canRunButton,
  cleanRoles,
  listAllows,
  runnersText,
  visibility,
  withoutRoles,
} from "./access.ts";
import { ADMIN_PERMISSIONS, VIEWER_PERMISSIONS, everywhere, tidy } from "../users/permissions.ts";

const netops = { ...everywhere("view"), buttons: "use" as const };
const looker = { ...everywhere("view"), buttons: "view" as const };
const buttonAdmin = { ...everywhere("view"), buttons: "manage" as const };
const nothing = tidy({});

test("Settings → Roles stays the master switch: a button's roles only narrow it", () => {
  // No roles on the button: everyone Settings → Roles lets press buttons, as before.
  assert.equal(canRunButton("viewer", VIEWER_PERMISSIONS, []), true);
  assert.equal(canRunButton("netops", netops, undefined), true);
  assert.equal(canRunButton("looker", looker, []), false, "View in Buttons can't press");
  assert.equal(canRunButton("none", nothing, []), false);
  // Limited to NetOps: only NetOps (and Admin).
  assert.equal(canRunButton("netops", netops, ["netops"]), true);
  assert.equal(canRunButton("viewer", VIEWER_PERMISSIONS, ["netops"]), false);
  // Listing a role never lets it press more than Settings → Roles does.
  assert.equal(canRunButton("looker", looker, ["looker"]), false);
  // Owner and Admin always run everything, whatever the list.
  assert.equal(canRunButton("admin", ADMIN_PERMISSIONS, ["netops"]), true);
  assert.equal(canRunButton("owner", ADMIN_PERMISSIONS, ["admin"]), true);
  // Admin only.
  assert.equal(canRunButton("netops", netops, ["admin"]), false);
});

test("lists are tidied: Owner and Admin never sit next to other roles; Admin alone means Admin only", () => {
  assert.deepEqual(cleanRoles(["netops", "admin", "netops", "owner", ""]), ["netops"]);
  assert.deepEqual(cleanRoles(["admin"]), ["admin"]);
  assert.deepEqual(cleanRoles(["owner"]), ["admin"]);
  assert.deepEqual(cleanRoles([]), []);
  assert.deepEqual(cleanRoles(undefined), []);
  assert.equal(listAllows("netops", ["admin"]), false);
});

test("a deleted role is taken off, and a list left empty is Admin only, never everyone", () => {
  assert.deepEqual(withoutRoles(["netops", "helpdesk"], ["netops"]), ["helpdesk"]);
  assert.deepEqual(withoutRoles(["netops"], ["netops"]), ["admin"]);
  assert.deepEqual(withoutRoles([], ["netops"]), [], "a button open to everyone stays open");
});

test("who sees what: admins of Buttons see all, others left out see it greyed or not at all", () => {
  assert.equal(visibility("viewer", VIEWER_PERMISSIONS, ["netops"], "grey"), "limited");
  assert.equal(visibility("viewer", VIEWER_PERMISSIONS, ["netops"], "hide"), "hidden");
  assert.equal(visibility("netops", netops, ["netops"], "hide"), "full");
  assert.equal(visibility("viewer", VIEWER_PERMISSIONS, [], "hide"), "full");
  // View-only roles still see the buttons open to everyone, as before.
  assert.equal(visibility("looker", looker, [], "hide"), "full");
  // Anyone who manages buttons sees every button in full, to edit it.
  assert.equal(visibility("lead", buttonAdmin, ["netops"], "hide"), "full");
  assert.equal(visibility("admin", ADMIN_PERMISSIONS, ["netops"], "hide"), "full");
});

test("who can run it, in words", () => {
  assert.equal(runnersText([]), "Admin");
  assert.equal(runnersText(["NetOps"]), "Admin and NetOps");
  assert.equal(runnersText(["NetOps", "Help desk"]), "Admin, NetOps and Help desk");
});

test("buttons keep their roles, copies too, and a deleted role leaves every list", async () => {
  process.chdir(await mkdtemp(path.join(tmpdir(), "button-roles-")));
  const store = await import("./store.server.ts");
  const { FREE_LIMITS, PLAN_LIMITS } = await import("../edition.ts");
  const pro = { ...FREE_LIMITS, name: "Pro license", ...PLAN_LIMITS.pro };
  const base = {
    devices: [{ name: "sw1", ip: "10.0.0.1" }],
    commands: ["show clock"],
    login: { mode: "ask" as const },
  };
  const { button: one } = await store.saveButton(
    { ...base, name: "Bounce", roles: ["netops", "admin", "helpdesk"] },
    pro,
    "malik",
  );
  assert.deepEqual(one.roles, ["netops", "helpdesk"]);
  const { button: two } = await store.saveButton(
    { ...base, name: "Only netops", roles: ["netops"] },
    pro,
    "malik",
  );
  const { button: open } = await store.saveButton({ ...base, name: "Open" }, pro, "malik");
  assert.deepEqual(open.roles, []);
  const copy = await store.duplicateButton(one.id, pro, "malik");
  assert.deepEqual(copy.roles, ["netops", "helpdesk"]);

  const changed = await store.forgetRole("netops");
  assert.deepEqual(changed.sort(), ["Bounce", "Bounce (copy)", "Only netops"]);
  const after = new Map((await store.loadButtons()).map((item) => [item.id, item.roles]));
  assert.deepEqual(after.get(one.id), ["helpdesk"]);
  assert.deepEqual(after.get(two.id), ["admin"], "left with no roles: Admin only");
  assert.deepEqual(after.get(open.id), []);

  assert.equal(await store.loadNoAccess(), "grey", "greyed out until an admin changes it");
  await store.saveNoAccess("hide");
  assert.equal(await store.loadNoAccess(), "hide");
});
