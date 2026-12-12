import path from "node:path";
import { readJsonFile, updateJsonFile } from "../files/json-file.server.ts";
import { matchGroups, MAX_GROUP_ROWS, type GroupRole, type GroupSource } from "./group-roles.ts";

/**
 * The Groups and roles table, kept in data/auth-settings.json next to the directory and SSO
 * settings. Before it existed, groups were set in three places: admin and read-only groups for
 * each sign-in method, and groups on each custom role. The first read moves those into the table,
 * in the order that decided before (admin groups, then custom roles in their order, then read-only
 * groups), so everyone keeps the role they had.
 */
const file = () => path.join(process.cwd(), "data", "auth-settings.json");
const rolesFile = () => path.join(process.cwd(), "data", "roles.json");

type OldMethod = { adminGroups?: unknown; viewerGroups?: unknown };
type Stored = {
  ldap?: OldMethod;
  sso?: OldMethod;
  groupRoles?: unknown;
  [other: string]: unknown;
};

const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "")
    : [];

/** The table made from the settings as they were before it. */
async function fromOldSettings(stored: Stored): Promise<GroupRole[]> {
  const rows: GroupRole[] = [];
  const add = (groups: string[], role: string, source: GroupSource) => {
    for (const group of groups) {
      const row = { group: group.trim(), label: "", role, source };
      if (!rows.some((r) => r.group === row.group && r.role === role && r.source === source))
        rows.push(row);
    }
  };
  add(strings(stored.ldap?.adminGroups), "admin", "directory");
  add(strings(stored.sso?.adminGroups), "admin", "sso");
  const roles = await readJsonFile<unknown>(rolesFile(), () => []);
  if (Array.isArray(roles)) {
    for (const role of roles as { id?: unknown; groups?: unknown }[]) {
      if (typeof role?.id === "string") add(strings(role.groups), role.id, "both");
    }
  }
  add(strings(stored.ldap?.viewerGroups), "viewer", "directory");
  add(strings(stored.sso?.viewerGroups), "viewer", "sso");
  return rows;
}

function tidyRows(value: unknown): GroupRole[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (row): row is GroupRole =>
        typeof row?.group === "string" &&
        typeof row.role === "string" &&
        ["directory", "sso", "both"].includes(row.source),
    )
    .map((row) => ({
      group: row.group,
      label: typeof row.label === "string" ? row.label : "",
      role: row.role,
      source: row.source,
    }));
}

/** The table, moved over from the old settings the first time. */
export async function loadGroupRoles(): Promise<GroupRole[]> {
  const stored = await readJsonFile<Stored>(file(), () => ({}));
  if (Array.isArray(stored.groupRoles)) return tidyRows(stored.groupRoles);
  const saved = await updateJsonFile<Stored>(
    file(),
    () => ({}),
    async (now) =>
      Array.isArray(now.groupRoles) ? now : { ...now, groupRoles: await fromOldSettings(now) },
    { mode: 0o600 },
  );
  return tidyRows(saved.groupRoles);
}

/** Checks and saves the table. `known` says whether a role exists (built-in or custom). */
export async function saveGroupRoles(
  input: GroupRole[],
  known: (role: string) => boolean,
): Promise<GroupRole[]> {
  const rows: GroupRole[] = [];
  for (const raw of input) {
    const row = {
      group: raw.group.trim(),
      label: raw.label.trim().replace(/\s+/g, " ").slice(0, 100),
      role: raw.role,
      source: raw.source,
    };
    if (!row.group) continue;
    if (row.role === "owner") throw new Error("No group can give the owner role.");
    if (!known(row.role)) {
      throw new Error(`The role for ${row.label || row.group} no longer exists. Choose another.`);
    }
    if (
      rows.some((r) => r.group.toLowerCase() === row.group.toLowerCase() && r.source === row.source)
    ) {
      throw new Error(
        `${row.label || row.group} is listed twice. Keep one row: the one nearest the top decides.`,
      );
    }
    rows.push(row);
  }
  if (rows.length > MAX_GROUP_ROWS) throw new Error(`Up to ${MAX_GROUP_ROWS} groups.`);
  await updateJsonFile<Stored>(
    file(),
    () => ({}),
    (now) => ({ ...now, groupRoles: rows }),
    {
      mode: 0o600,
    },
  );
  return rows;
}

/**
 * The role for a directory or SSO user from their groups: the first row in the table with one of
 * their groups. Rows whose role was removed are skipped. null when no row matches.
 */
export async function roleFromGroups(
  groups: string[],
  method: "directory" | "sso",
  same: (a: string, b: string) => boolean,
): Promise<string | null> {
  const { loadRoles } = await import("./roles.server.ts");
  // One read of roles.json for every row.
  const live = new Set(["admin", "viewer", ...(await loadRoles()).map((role) => role.id)]);
  const rows = (await loadGroupRoles()).filter((row) => live.has(row.role));
  return matchGroups(rows, method, groups, same)?.row.role ?? null;
}

/**
 * Only roles within the editor's own access can be given to a group (or to everyone from the SSO
 * provider), as with giving a role to a user.
 */
export async function requireRolesWithinMine(roles: string[]): Promise<void> {
  const { currentAccount } = await import("../gate/session.server.ts");
  const { covers } = await import("./permissions.ts");
  const { permissionsOf, roleName } = await import("./roles.server.ts");
  const account = await currentAccount();
  if (!account) throw new Error("Sign in first.");
  for (const role of new Set(roles)) {
    if (!covers(account.permissions, await permissionsOf(role))) {
      const { audit } = await import("../audit/log.server.ts");
      await audit("access.denied", "tried to give a group a role with more access than their own");
      throw new Error(
        `You can't give a group the role ${await roleName(role)}: it has more access than you have.`,
      );
    }
  }
}

/** How many rows give each role, to stop a role in use from being removed. */
export async function rowsUsingRole(role: string): Promise<GroupRole[]> {
  return (await loadGroupRoles()).filter((row) => row.role === role);
}
