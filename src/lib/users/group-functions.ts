import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { MAX_GROUP_ROWS, type GroupRole } from "./group-roles";

// Groups and roles (Settings → Sign-in): who manages sign-in decides which group gets which role.

export type GroupRolesView = {
  rows: GroupRole[];
  /** Every role a row can give: the built-in admin and read-only, then custom roles. */
  roles: { id: string; name: string }[];
  /** Directory or SSO is on a licence that has it. */
  unlocked: boolean;
  /** SSO settings are filled in (it may be off), so Test SSO sign-in can run. */
  ssoTestable: boolean;
  /** Directory settings are saved (it may be off), so groups can be found and users looked up. */
  directoryReady: boolean;
};

async function view(): Promise<GroupRolesView> {
  const { loadGroupRoles } = await import("./group-roles.server");
  const { loadRoles } = await import("./roles.server");
  const { hasFeature } = await import("../license/store.server");
  const { FEATURES } = await import("../edition");
  return {
    rows: await loadGroupRoles(),
    roles: [
      { id: "admin", name: "Admin" },
      { id: "viewer", name: "Read-only" },
      ...(await loadRoles()).map((role) => ({ id: role.id, name: role.name })),
    ],
    unlocked: (await hasFeature(FEATURES.ldap)) || (await hasFeature(FEATURES.sso)),
    ssoTestable: await (async () => {
      if (!(await hasFeature(FEATURES.sso))) return false;
      const { loadSso } = await import("../sso/settings.server");
      const sso = await loadSso();
      return Boolean(sso.issuer && sso.clientId && sso.baseUrl);
    })(),
    directoryReady: await (async () => {
      if (!(await hasFeature(FEATURES.ldap))) return false;
      const { loadLdap } = await import("../directory/settings.server");
      const ldap = await loadLdap();
      return Boolean(ldap.url && ldap.baseDn);
    })(),
  };
}

export const getGroupRoles = createServerFn({ method: "GET" }).handler(
  async (): Promise<GroupRolesView> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("signin", "manage");
    return view();
  },
);

const row = z.object({
  group: z.string().max(500),
  label: z.string().max(200),
  role: z.string().min(1).max(100),
  source: z.enum(["directory", "sso", "both"]),
});

export const saveGroupRolesFn = createServerFn({ method: "POST" })
  .validator(z.object({ rows: z.array(row).max(MAX_GROUP_ROWS) }))
  .handler(async ({ data }): Promise<GroupRolesView> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("signin", "manage");
    const { loadGroupRoles, requireRolesWithinMine, saveGroupRoles } =
      await import("./group-roles.server");
    const before = await loadGroupRoles();
    // Rows that give a role are checked only when new or changed, so someone with less access can
    // still reorder or remove rows an admin made.
    const added = data.rows.filter(
      (next) =>
        !before.some(
          (old) =>
            old.group === next.group.trim() && old.role === next.role && old.source === next.source,
        ),
    );
    await requireRolesWithinMine(added.map((next) => next.role));
    await requireNothingRaised(before, data.rows);
    const { roleExists } = await import("./roles.server");
    const known = new Set<string>();
    for (const next of data.rows) if (await roleExists(next.role)) known.add(next.role);
    const saved = await saveGroupRoles(data.rows, (role) => known.has(role));
    const { loadLdap } = await import("../directory/settings.server");
    const { loadSso } = await import("../sso/settings.server");
    const { rowsFor } = await import("./group-roles");
    const warnings: string[] = [];
    if ((await loadLdap()).enabled && !rowsFor(saved, "directory").length)
      warnings.push("directory sign-in is on with no groups: nobody can sign in with it");
    const sso = await loadSso();
    if (sso.enabled && !sso.allowEveryone && !rowsFor(saved, "sso").length)
      warnings.push("SSO is on with no groups: nobody can sign in with it");
    const { roleNamer } = await import("./roles.server");
    const name = await roleNamer();
    const { audit } = await import("../audit/log.server");
    await audit(
      "auth.groups",
      `${saved.length} group${saved.length === 1 ? "" : "s"}${
        saved.length
          ? `: ${saved
              .slice(0, 10)
              .map((item) => `${item.label || item.group} → ${name(item.role)} (${item.source})`)
              .join("; ")}${saved.length > 10 ? ` and ${saved.length - 10} more` : ""}`
          : ""
      }${warnings.length ? `; ${warnings.join("; ")}` : ""}`,
    );
    return view();
  });

/**
 * Someone with less access may reorder or remove rows, but not so that a group's members would get
 * a role beyond the editor's own (moving a row above an Admin row below it, say). The SSO setting
 * that lets everyone else from the provider in counts as a last row.
 */
async function requireNothingRaised(before: GroupRole[], input: z.infer<typeof row>[]) {
  const { currentAccount } = await import("../gate/session.server");
  const { covers } = await import("./permissions");
  const { permissionsOf, roleName } = await import("./roles.server");
  const { raisedBy } = await import("./group-roles");
  const { loadSso } = await import("../sso/settings.server");
  const account = await currentAccount();
  if (!account) throw new Error("Sign in first.");
  const sso = await loadSso();
  const everyone: GroupRole[] = sso.allowEveryone
    ? [
        {
          group: "\u0000everyone",
          label: "everyone else from the provider",
          role: sso.everyoneRole,
          source: "sso",
        },
      ]
    : [];
  const after = input
    .filter((item) => item.group.trim())
    .map((item) => ({ ...item, group: item.group.trim() }));
  const roles = new Set([...before, ...after, ...everyone].map((item) => item.role));
  const high = new Set<string>();
  for (const role of roles)
    if (!covers(account.permissions, await permissionsOf(role))) high.add(role);
  if (!high.size) return;
  const raised = raisedBy([...before, ...everyone], [...after, ...everyone], (role) =>
    high.has(role),
  );
  if (!raised) return;
  const { audit } = await import("../audit/log.server");
  await audit(
    "access.denied",
    "tried to reorder groups and roles so a group gets more access than their own",
  );
  throw new Error(
    `You can't remove, change or move ${raised.moved.label || raised.moved.group} below ${raised.above.label || raised.above.group}: its members would get ${await roleName(raised.above.role)}, which has more access than you have.`,
  );
}

export type GroupCheck = {
  role: string | null;
  roleName: string | null;
  /** The row that decided (1-based, as numbered on the page); null for none or "everyone". */
  rowNumber: number | null;
  /** How it was decided, in a sentence. */
  text: string;
  /** The groups looked up in the directory, when checked by username. */
  found?: string[];
};

/** The saved directory settings and service account password, for finding groups and users. */
async function savedDirectory() {
  const { requireFeature } = await import("../license/store.server");
  const { FEATURES } = await import("../edition");
  await requireFeature(FEATURES.ldap, "Directory sign-in");
  const { ldapBindPassword, loadLdap } = await import("../directory/settings.server");
  const ldap = await loadLdap();
  if (!ldap.url || !ldap.baseDn)
    throw new Error("Save the directory settings first (Settings → Sign-in → Directory).");
  return { ldap, password: await ldapBindPassword() };
}

/** Find group: directory groups whose name contains the text, to add to the table. */
export const findDirectoryGroups = createServerFn({ method: "POST" })
  .validator(z.object({ query: z.string().max(100) }))
  .handler(async ({ data }) => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("signin", "manage");
    const { ldap, password } = await savedDirectory();
    const { ldapFindGroups } = await import("../directory/ldap.server");
    const found = await ldapFindGroups(ldap, password, data.query);
    if (!found.ok) throw new Error(found.message);
    return { groups: found.groups, more: found.more };
  });

/**
 * Who would get which role: the role one person would sign in with, from the groups they are in,
 * using the rows as they are on the page (saved or not).
 */
export const checkGroupRoles = createServerFn({ method: "POST" })
  .validator(
    z.object({
      rows: z.array(row).max(MAX_GROUP_ROWS),
      method: z.enum(["directory", "sso"]),
      groups: z.array(z.string().max(500)).max(2000),
      /** Directory only: look the person's groups up by username instead (no password). */
      username: z.string().max(128).optional(),
    }),
  )
  .handler(async ({ data }): Promise<GroupCheck> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("signin", "manage");
    let found: string[] | undefined;
    if (data.method === "directory" && data.username?.trim()) {
      const { ldap, password } = await savedDirectory();
      const { ldapLookupUser } = await import("../directory/ldap.server");
      const user = await ldapLookupUser(ldap, password, data.username);
      if (!user.ok) return { role: null, roleName: null, rowNumber: null, text: user.message };
      found = user.groups;
    }
    const decided = await decide(data, found ?? data.groups);
    return found ? { ...decided, found } : decided;
  });

async function decide(
  data: { rows: z.infer<typeof row>[]; method: "directory" | "sso" },
  given: string[],
): Promise<GroupCheck> {
  const { matchGroups } = await import("./group-roles");
  const { roleExists, roleName } = await import("./roles.server");
  const { sameDn } = await import("../directory/ldap.server");
  const same =
    data.method === "directory"
      ? sameDn
      : (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const groups = given.map((group) => group.trim()).filter(Boolean);
  const rows = data.rows.filter((item) => item.group.trim());
  // Rows whose role was removed are skipped at sign-in, so here too.
  const live: { row: (typeof rows)[number]; at: number }[] = [];
  for (const [at, item] of rows.entries())
    if (item.role !== "owner" && (await roleExists(item.role))) live.push({ row: item, at });
  const found = matchGroups(
    live.map((item) => ({ ...item.row, group: item.row.group.trim() })),
    data.method,
    groups,
    same,
  );
  if (found) {
    const at = live[found.index].at;
    const name = await roleName(found.row.role);
    return {
      role: found.row.role,
      roleName: name,
      rowNumber: at + 1,
      text: `Signs in as ${name}: row ${at + 1} (${found.row.label || found.row.group}) is the first row with one of these groups.`,
    };
  }
  if (data.method === "sso") {
    const { loadSso } = await import("../sso/settings.server");
    const sso = await loadSso();
    if (sso.allowEveryone && (await roleExists(sso.everyoneRole))) {
      const name = await roleName(sso.everyoneRole);
      return {
        role: sso.everyoneRole,
        roleName: name,
        rowNumber: null,
        text: `Signs in as ${name}: no row matches, and SSO lets everyone else from the provider sign in with that role.`,
      };
    }
  }
  return {
    role: null,
    roleName: null,
    rowNumber: null,
    text: groups.length
      ? `Can't sign in: no ${data.method === "directory" ? "directory" : "SSO"} row has any of these groups.`
      : "Can't sign in: no groups given.",
  };
}
