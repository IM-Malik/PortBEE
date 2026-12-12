/**
 * A role: "owner" (the first account, full control), "admin" (full control), "viewer" (read-only),
 * or the id of a custom role made in Settings → Roles. Roles other than admin need a license with roles.
 */
export type Role = string;

export type UserRow = {
  username: string;
  created: string | null;
  /** The first account. It cannot be removed. */
  owner: boolean;
  /** The saved role. It stays in force after the license ends; it just can't be changed until renewed. */
  role: Role;
  /** The role's name as people see it. */
  roleName: string;
  /** "directory" (LDAP/AD) or "sso": signs in elsewhere, with the role taken from groups. */
  source: "local" | "directory" | "sso";
};

export const ROLE_NAMES: Record<string, string> = {
  owner: "Owner",
  admin: "Admin",
  viewer: "Read-only",
};
