/**
 * Groups and roles (Settings → Sign-in): one ordered table that gives directory (LDAP / Active
 * Directory) and SSO groups a role, built-in or custom. When someone is in several listed groups,
 * the row nearest the top wins.
 */
export type GroupSource = "directory" | "sso" | "both";

export type GroupRole = {
  /** A group DN for the directory; a group Object ID (Entra) or name (Okta, Google…) for SSO. */
  group: string;
  /** Optional name to show next to the group, e.g. the Entra group's display name. */
  label: string;
  /** "admin", "viewer" or a custom role's id. Never "owner". */
  role: string;
  /** Which sign-in method the row is for. */
  source: GroupSource;
};

export const GROUP_SOURCES: { id: GroupSource; label: string }[] = [
  { id: "both", label: "Directory and SSO" },
  { id: "directory", label: "Directory" },
  { id: "sso", label: "SSO" },
];

export const MAX_GROUP_ROWS = 200;

/**
 * Which sign-in method a group belongs to, from how it is written: a DN (`CN=…,DC=…`) is a
 * directory group; anything else (an Entra Object ID, an Okta or Google group name) is an SSO
 * group. The page sets each row's source this way, so nobody has to choose it.
 */
export function sourceOf(group: string): GroupSource {
  return /^\s*[a-z][\w.-]*\s*=/i.test(group) ? "directory" : "sso";
}

/** The rows a sign-in method uses, in order. */
export const rowsFor = (rows: GroupRole[], method: "directory" | "sso") =>
  rows.filter((row) => row.source === "both" || row.source === method);

/** The first row (by position in the table) with a group the person is in; null when none. */
export function matchGroups(
  rows: GroupRole[],
  method: "directory" | "sso",
  groups: string[],
  same: (a: string, b: string) => boolean,
): { row: GroupRole; index: number } | null {
  for (const [index, row] of rows.entries()) {
    if (row.source !== "both" && row.source !== method) continue;
    if (groups.some((group) => same(group, row.group))) return { row, index };
  }
  return null;
}

const keyOf = (row: GroupRole) => `${row.source}|${row.group.trim().toLowerCase()}|${row.role}`;

/**
 * Changes to the table that would give someone a role beyond the editor's access (`beyond`): a row
 * that came before such a row, removed, changed or moved below it. Its members would then reach the
 * higher role. Adding rows above it, or removing the higher row itself, only ever gives less.
 * Returns the first such pair, or null when the change is safe.
 */
export function raisedBy(
  before: GroupRole[],
  after: GroupRole[],
  beyond: (role: string) => boolean,
): { moved: GroupRole; above: GroupRole } | null {
  const was = before.map(keyOf);
  const now = after.map(keyOf);
  for (const [at, high] of after.entries()) {
    if (!beyond(high.role)) continue;
    const old = was.indexOf(keyOf(high));
    if (old < 0) continue; // A new row with such a role is refused on its own.
    for (let i = 0; i < old; i++) {
      const still = now.indexOf(was[i]);
      if (still < 0 || still > at) return { moved: before[i], above: high };
    }
  }
  return null;
}
