import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  ADMIN_PERMISSIONS,
  BUILTIN_ROLES,
  VIEWER_PERMISSIONS,
  tidy,
  type CustomRole,
  type Permissions,
} from "./permissions.ts";
import { readJsonFile, withFileLock, writeJsonFile } from "../files/json-file.server.ts";

/**
 * Custom roles (Settings → Roles), kept in data/roles.json. The built-in roles, owner, admin and
 * read-only, are not stored: they are fixed.
 */
const rolesPath = () => path.join(process.cwd(), "data", "roles.json");

/** No file yet: no custom roles. A file that can't be read throws, so a save never replaces it (C-1). */
export async function loadRoles(): Promise<CustomRole[]> {
  {
    const parsed = await readJsonFile<Partial<CustomRole>[]>(rolesPath(), () => []);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((row) => typeof row.id === "string" && typeof row.name === "string")
      .map((row) => ({
        id: row.id!,
        name: row.name!,
        description: typeof row.description === "string" ? row.description : "",
        permissions: tidy((row.permissions ?? {}) as Record<string, unknown>),
      }));
  }
}

async function saveRoles(roles: CustomRole[]) {
  await writeJsonFile(rolesPath(), roles, { mode: 0o644 });
}

/** Read, change and write roles.json one change at a time (C-2). */
function locked<T>(work: () => Promise<T>): Promise<T> {
  return withFileLock(rolesPath(), async () => {
    // Roles used to hold their own groups: move them into Groups and roles before any change
    // writes roles.json without them.
    const { loadGroupRoles } = await import("./group-roles.server.ts");
    await loadGroupRoles();
    return work();
  });
}

/** What a role may do. A custom role that no longer exists gives nothing. */
export async function permissionsOf(role: string): Promise<Permissions> {
  if (role === "owner" || role === "admin") return ADMIN_PERMISSIONS;
  if (role === "viewer") return VIEWER_PERMISSIONS;
  const found = (await loadRoles()).find((item) => item.id === role);
  return found ? found.permissions : tidy({});
}

export async function roleExists(role: string): Promise<boolean> {
  return (
    (BUILTIN_ROLES as readonly string[]).includes(role) ||
    (await loadRoles()).some((item) => item.id === role)
  );
}

/** A role's name as people see it. */
/** Role names for many users from one read of roles.json (E-1). */
export async function roleNamer(): Promise<(role: string) => string> {
  const custom = new Map((await loadRoles()).map((item) => [item.id, item.name]));
  return (role) =>
    role === "owner"
      ? "Owner"
      : role === "admin"
        ? "Admin"
        : role === "viewer"
          ? "Read-only"
          : (custom.get(role) ?? "Removed role");
}

export async function roleName(role: string): Promise<string> {
  if (role === "owner") return "Owner";
  if (role === "admin") return "Admin";
  if (role === "viewer") return "Read-only";
  return (await loadRoles()).find((item) => item.id === role)?.name ?? "Removed role";
}

function clean(
  input: {
    name: string;
    description: string;
    permissions: Record<string, unknown>;
  },
  others: CustomRole[],
) {
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name || name.length > 40) throw new Error("Give the role a name of up to 40 characters.");
  if (["owner", "admin", "read-only", "readonly", "viewer"].includes(name.toLowerCase()))
    throw new Error(`"${name}" is a built-in role. Choose another name.`);
  if (others.some((item) => item.name.toLowerCase() === name.toLowerCase()))
    throw new Error(`There is already a role called ${name}.`);
  return {
    name,
    description: input.description.trim().slice(0, 200),
    permissions: tidy(input.permissions),
  };
}

export function addRole(input: {
  name: string;
  description: string;
  permissions: Record<string, unknown>;
}): Promise<CustomRole> {
  return locked(async () => {
    const roles = await loadRoles();
    if (roles.length >= 50) throw new Error("Up to 50 roles.");
    const role: CustomRole = { id: randomUUID(), ...clean(input, roles) };
    await saveRoles([...roles, role]);
    return role;
  });
}

export function updateRole(
  id: string,
  input: {
    name: string;
    description: string;
    permissions: Record<string, unknown>;
  },
): Promise<CustomRole> {
  return locked(async () => {
    const roles = await loadRoles();
    const existing = roles.find((item) => item.id === id);
    if (!existing) throw new Error("That role no longer exists.");
    const role: CustomRole = {
      id,
      ...clean(
        input,
        roles.filter((item) => item.id !== id),
      ),
    };
    await saveRoles(roles.map((item) => (item.id === id ? role : item)));
    return role;
  });
}

/** Removes a role nobody has. `inUse` lists who still has it. */
export function removeRole(id: string, inUse: string[]): Promise<CustomRole> {
  return locked(async () => {
    const roles = await loadRoles();
    const existing = roles.find((item) => item.id === id);
    if (!existing) throw new Error("That role no longer exists.");
    const { rowsUsingRole } = await import("./group-roles.server.ts");
    const rows = await rowsUsingRole(id);
    if (rows.length) {
      const names = rows.slice(0, 3).map((row) => row.label || row.group);
      throw new Error(
        `${existing.name} is given to the group${rows.length > 1 ? "s" : ""} ${names.join(", ")}${rows.length > 3 ? ` and ${rows.length - 3} more` : ""} in Settings → Sign-in → Groups and roles. Change ${rows.length > 1 ? "those rows" : "that row"} first.`,
      );
    }
    if (inUse.length) {
      const names =
        inUse.slice(0, 5).join(", ") + (inUse.length > 5 ? ` and ${inUse.length - 5} more` : "");
      throw new Error(`${existing.name} is still given to ${names}. Give them another role first.`);
    }
    await saveRoles(roles.filter((item) => item.id !== id));
    return existing;
  });
}
