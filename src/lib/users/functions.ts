import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { CustomRole, Permissions } from "./permissions";
import type { Role, UserRow } from "./types";

// Users and roles. "Users & roles" at Admin manages them; anyone can change their own password.
// Roles other than Admin can be made, changed and given only while the license includes roles (Pro);
// once given, they stay in force after it ends.

export type RoleOption = { id: string; name: string; builtin: boolean };

export const getUsers = createServerFn({ method: "GET" }).handler(
  async (): Promise<{
    me: string;
    myRole: Role;
    canManage: boolean;
    rolesOn: boolean;
    users: UserRow[];
    roles: RoleOption[];
  }> => {
    const { requireUser } = await import("../gate/session.server");
    await requireUser();
    const { currentAccount, listUsers } = await import("../gate/session.server");
    const { hasFeature } = await import("../license/store.server");
    const { FEATURES } = await import("../edition");
    const { allows } = await import("./permissions");
    const { loadRoles } = await import("./roles.server");
    const account = await currentAccount();
    if (!account) throw new Error("Sign in first.");
    const users = await listUsers();
    // Without "Users & roles", people see only themselves (to change their own password).
    const visible = allows(account.permissions, "users", "view")
      ? users
      : users.filter((user) => user.username === account.username);
    const roles: RoleOption[] = [
      { id: "admin", name: "Admin", builtin: true },
      { id: "viewer", name: "Read-only", builtin: true },
      ...(await loadRoles()).map((role) => ({ id: role.id, name: role.name, builtin: false })),
    ];
    return {
      me: account.username,
      myRole: account.role,
      canManage: allows(account.permissions, "users", "manage"),
      rolesOn: await hasFeature(FEATURES.roles),
      users: visible,
      roles,
    };
  },
);

/** Refuses when the signed-in account would give out (or act on) more access than it has. */
async function withinMine(role: Role, what: string) {
  const { currentAccount } = await import("../gate/session.server");
  const { covers } = await import("./permissions");
  const { permissionsOf } = await import("./roles.server");
  const account = await currentAccount();
  if (!account) throw new Error("Sign in first.");
  // The owner has the same permissions as an admin, but is above every admin: nobody else can act
  // on the owner account, whatever their own permissions (audit S-1).
  const onOwner = role === "owner" && account.role !== "owner";
  if (onOwner || !covers(account.permissions, await permissionsOf(role))) {
    const { audit } = await import("../audit/log.server");
    await audit("access.denied", `tried to ${what} a role with more access than their own`);
    throw new Error(`You can't ${what} someone with more access than you have.`);
  }
}

async function roleOf(username: string): Promise<Role> {
  const { listUsers } = await import("../gate/session.server");
  const user = (await listUsers()).find((row) => row.username === username);
  if (!user) throw new Error("That user no longer exists.");
  return user.role;
}

const roleId = z.string().min(1).max(60);

export const createUser = createServerFn({ method: "POST" })
  .validator(
    z.object({
      username: z.string().trim().min(1).max(40),
      password: z.string().max(200),
      role: roleId.default("admin"),
    }),
  )
  .handler(async ({ data }): Promise<UserRow[]> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("users", "manage");
    await withinMine(data.role, "add");
    const { addUser } = await import("../gate/session.server");
    const { roleName } = await import("./roles.server");
    const users = await addUser(data.username, data.password, data.role);
    const { audit } = await import("../audit/log.server");
    await audit("user.add", `${data.username.trim()} (${await roleName(data.role)})`);
    return users;
  });

export const changeUserPassword = createServerFn({ method: "POST" })
  .validator(
    z.object({
      username: z.string().min(1).max(40),
      password: z.string().max(200),
      current: z.string().max(200).optional(),
    }),
  )
  .handler(async ({ data }): Promise<UserRow[]> => {
    const { requireUser } = await import("../gate/session.server");
    const me = await requireUser();
    const { requireArea, setUserPassword } = await import("../gate/session.server");
    // Your own password: anyone. Someone else's: "Users & roles" at Admin, and only for people with no more access.
    if (data.username !== me) {
      await requireArea("users", "manage");
      await withinMine(await roleOf(data.username), "reset the password of");
    }
    const users = await setUserPassword(me, data.username, data.password, data.current);
    const { audit } = await import("../audit/log.server");
    if (data.username === me) await audit("user.own-password");
    else await audit("user.password", data.username);
    return users;
  });

export const changeUserRole = createServerFn({ method: "POST" })
  .validator(z.object({ username: z.string().min(1).max(40), role: roleId }))
  .handler(async ({ data }): Promise<UserRow[]> => {
    const { requireArea } = await import("../gate/session.server");
    const me = await requireArea("users", "manage");
    if (data.username === me) throw new Error("You cannot change your own role.");
    await withinMine(await roleOf(data.username), "change the role of");
    await withinMine(data.role, "give out");
    const { setUserRole } = await import("../gate/session.server");
    const { roleName } = await import("./roles.server");
    const users = await setUserRole(data.username, data.role);
    const { audit } = await import("../audit/log.server");
    await audit("user.role", `${data.username} is now ${await roleName(data.role)}`);
    return users;
  });

export const deleteUser = createServerFn({ method: "POST" })
  .validator(z.object({ username: z.string().min(1).max(40) }))
  .handler(async ({ data }): Promise<UserRow[]> => {
    const { requireArea } = await import("../gate/session.server");
    const me = await requireArea("users", "manage");
    await withinMine(await roleOf(data.username), "remove");
    const { removeUser } = await import("../gate/session.server");
    const users = await removeUser(me, data.username);
    const { forgetUser } = await import("../buttons/my-logins.server");
    await forgetUser(data.username);
    // Their personal device logins go with them.
    const { forgetUserLogins } = await import("../devices/logins.server");
    await forgetUserLogins(data.username);
    const { audit } = await import("../audit/log.server");
    await audit("user.remove", data.username);
    return users;
  });

// ---- Roles ------------------------------------------------------------------------------

export type RolesView = {
  roles: CustomRole[];
  mine: Permissions;
  canManage: boolean;
  rolesOn: boolean;
  usedBy: Record<string, number>;
};

async function rolesView(): Promise<RolesView> {
  const { currentAccount, listUsers } = await import("../gate/session.server");
  const { hasFeature } = await import("../license/store.server");
  const { FEATURES } = await import("../edition");
  const { allows } = await import("./permissions");
  const { loadRoles } = await import("./roles.server");
  const account = await currentAccount();
  if (!account) throw new Error("Sign in first.");
  const usedBy: Record<string, number> = {};
  for (const user of await listUsers()) usedBy[user.role] = (usedBy[user.role] ?? 0) + 1;
  return {
    roles: await loadRoles(),
    mine: account.permissions,
    canManage: allows(account.permissions, "users", "manage"),
    rolesOn: await hasFeature(FEATURES.roles),
    usedBy,
  };
}

export const getRoles = createServerFn({ method: "GET" }).handler(async (): Promise<RolesView> => {
  const { requireArea } = await import("../gate/session.server");
  await requireArea("users", "view");
  return rolesView();
});

const roleInput = z.object({
  name: z.string().max(80),
  description: z.string().max(400),
  permissions: z.record(z.string(), z.string()),
});

/** A role's access must fit inside the editor's own. */
async function checkRoleAccess(permissions: Record<string, unknown>) {
  const { currentAccount } = await import("../gate/session.server");
  const { covers, tidy } = await import("./permissions");
  const account = await currentAccount();
  if (!account || !covers(account.permissions, tidy(permissions))) {
    throw new Error(
      "A role can't have more access than you have yourself. Lower the areas where it goes beyond yours.",
    );
  }
}

async function needRoles() {
  const { requireFeature } = await import("../license/store.server");
  const { FEATURES } = await import("../edition");
  await requireFeature(FEATURES.roles, "Custom roles");
}

export const saveRole = createServerFn({ method: "POST" })
  .validator(roleInput.extend({ id: z.string().uuid().nullable() }))
  .handler(async ({ data }): Promise<RolesView & { savedId: string }> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("users", "manage");
    await needRoles();
    await checkRoleAccess(data.permissions);
    const { addRole, updateRole } = await import("./roles.server");
    const { id, ...input } = data;
    if (id) await withinMine(id, "change");
    const role = id ? await updateRole(id, input) : await addRole(input);
    const { audit } = await import("../audit/log.server");
    const { AREAS, LEVEL_NAMES } = await import("./permissions");
    const summary = AREAS.filter((area) => role.permissions[area.id] !== "none")
      .map((area) => `${area.label}: ${LEVEL_NAMES[role.permissions[area.id]]}`)
      .join(", ");
    await audit(id ? "role.edit" : "role.add", `${role.name} (${summary || "no access"})`);
    return { ...(await rolesView()), savedId: role.id };
  });

export const deleteRole = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().uuid() }))
  .handler(async ({ data }): Promise<RolesView> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("users", "manage");
    await withinMine(data.id, "remove");
    const { listUsers } = await import("../gate/session.server");
    const { removeRole } = await import("./roles.server");
    const inUse = (await listUsers())
      .filter((user) => user.role === data.id)
      .map((user) => user.username);
    const role = await removeRole(data.id, inUse);
    // Buttons limited to this role stop listing it (one left with no roles is Admin only).
    const { forgetRole } = await import("../buttons/store.server");
    const buttons = await forgetRole(role.id);
    const { audit } = await import("../audit/log.server");
    await audit(
      "role.remove",
      buttons.length
        ? `${role.name} (taken off the buttons ${buttons.slice(0, 10).join(", ")}${buttons.length > 10 ? ` and ${buttons.length - 10} more` : ""})`
        : role.name,
    );
    return rolesView();
  });
