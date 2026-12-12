import path from "node:path";
import { open, seal } from "../crypto/secret-box.server.ts";
import { DEFAULT_LDAP, type LdapSettings } from "./types.ts";
import { readJsonFile, withFileLock, writeJsonFile } from "../files/json-file.server.ts";

/** Sign-in settings (LDAP now, SSO later) in data/auth-settings.json. Passwords are encrypted. */
type Stored = { ldap?: Partial<LdapSettings> & { bindPass?: string | null } };

const file = () => path.join(process.cwd(), "data", "auth-settings.json");

/** No file yet: no settings. A file that can't be read throws, so a save never replaces it. */
async function read(): Promise<Stored> {
  return readJsonFile<Stored>(file(), () => ({}));
}

async function write(next: Stored) {
  await writeJsonFile(file(), next, { mode: 0o600 });
}

type Old = { adminGroups?: unknown; viewerGroups?: unknown };

export async function loadLdap(): Promise<LdapSettings> {
  // adminGroups and viewerGroups moved to Groups and roles.
  const {
    bindPass,
    adminGroups: _a,
    viewerGroups: _v,
    ...rest
  } = ((await read()).ldap ?? {}) as Partial<LdapSettings> & Old & { bindPass?: string | null };
  return { ...DEFAULT_LDAP, ...rest, hasBindPassword: Boolean(bindPass) };
}

/** The service account password, for the server's own use. */
export async function ldapBindPassword(): Promise<string | null> {
  const sealed = (await read()).ldap?.bindPass;
  return sealed ? open(sealed) : null;
}

/** `bindPassword`: a new password, "" to keep the saved one, null to remove it. */
export async function saveLdap(
  next: Omit<LdapSettings, "hasBindPassword">,
  bindPassword: string | null,
): Promise<LdapSettings> {
  if (next.enabled) {
    if (!/^ldaps?:\/\/[^\s/]+/i.test(next.url))
      throw new Error("The server address must start with ldaps:// or ldap://.");
    if (!next.baseDn.trim()) throw new Error("Enter the base DN, for example DC=corp,DC=local.");
    if (!next.userFilter.includes("{username}"))
      throw new Error("The user filter must contain {username}.");
    const { loadGroupRoles } = await import("../users/group-roles.server.ts");
    const { rowsFor } = await import("../users/group-roles.ts");
    if (!rowsFor(await loadGroupRoles(), "directory").length) {
      throw new Error(
        "Add at least one directory group in Groups and roles (below) first. Only members of those groups can sign in.",
      );
    }
    if (/^ldap:\/\//i.test(next.url) && !next.startTls) {
      throw new Error(
        "Passwords would cross the network in clear text. Use ldaps:// or turn on StartTLS.",
      );
    }
  }
  // One change to auth-settings.json at a time (the SSO settings are in it too).
  await withFileLock(file(), async () => {
    const stored = await read();
    const bindPass =
      bindPassword === null
        ? null
        : bindPassword
          ? seal(bindPassword)
          : (stored.ldap?.bindPass ?? null);
    const clean = {
      ...next,
      url: next.url.trim(),
      bindDn: next.bindDn.trim(),
      baseDn: next.baseDn.trim(),
      userFilter: next.userFilter.trim(),
      usernameAttribute: next.usernameAttribute.trim() || "sAMAccountName",
    };
    await write({ ...stored, ldap: { ...clean, bindPass } });
  });
  return loadLdap();
}
