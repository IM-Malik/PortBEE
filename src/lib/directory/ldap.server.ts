import { Client, InvalidCredentialsError } from "ldapts";
import type { LdapSettings, LdapTestStep } from "./types.ts";

export type LdapResult =
  | { ok: true; username: string; dn: string; role: string; groups: string[] }
  | { ok: false; reason: "unknown" | "password" | "group" | "error"; message: string };

/** RFC 4515: characters that must be escaped inside a search filter value. */
export function escapeFilter(value: string): string {
  return value.replace(
    /[\\*()\0]/g,
    (char) => `\\${char.charCodeAt(0).toString(16).padStart(2, "0")}`,
  );
}

/** DNs compared without case or spaces after commas. */
export function sameDn(a: string, b: string): boolean {
  const norm = (dn: string) =>
    dn
      .toLowerCase()
      .replace(/\s*,\s*/g, ",")
      .replace(/\s*=\s*/g, "=")
      .trim();
  return norm(a) === norm(b);
}

function tlsOptions(settings: LdapSettings) {
  return {
    rejectUnauthorized: settings.verifyCert,
    ...(settings.caCert.trim() ? { ca: [settings.caCert] } : {}),
  };
}

async function connect(settings: LdapSettings): Promise<Client> {
  const secure = /^ldaps:\/\//i.test(settings.url);
  // TLS options make the client use TLS from the first byte, so they are given only for ldaps://.
  // ldap:// connections are upgraded with StartTLS instead.
  const client = new Client({
    url: settings.url,
    timeout: 10000,
    connectTimeout: 8000,
    strictDN: false,
    ...(secure ? { tlsOptions: tlsOptions(settings) } : {}),
  });
  if (!secure && settings.startTls) await client.startTLS(tlsOptions(settings));
  return client;
}

function first(value: unknown): string {
  if (Array.isArray(value)) return first(value[0]);
  if (Buffer.isBuffer(value)) return value.toString("utf8");
  return typeof value === "string" ? value : "";
}

/** Directories differ in the case of attribute names (memberOf, memberof), so look them up without case. */
function attr(entry: Record<string, unknown>, name: string): unknown {
  const key = Object.keys(entry).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? entry[key] : undefined;
}

function many(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  return (Array.isArray(value) ? value : [value]).map((item) => first(item)).filter(Boolean);
}

/**
 * Checks a username and password against the directory and works out the role from groups.
 * `log` collects plain-language steps for the Test button.
 */
export async function ldapAuthenticate(
  settings: LdapSettings,
  bindPassword: string | null,
  username: string,
  password: string,
  log?: (step: LdapTestStep) => void,
): Promise<LdapResult> {
  const say = (ok: boolean, text: string) => log?.({ ok, text });
  // An empty password makes many directories accept an "anonymous" sign-in. Never allow it.
  if (!password) return { ok: false, reason: "password", message: "Enter a password." };
  if (!username.trim() || username.length > 128)
    return { ok: false, reason: "unknown", message: "Unknown user." };

  let client: Client | null = null;
  try {
    client = await connect(settings);
    if (settings.bindDn) {
      await client.bind(settings.bindDn, bindPassword ?? "");
      say(true, `Connected to ${settings.url} and signed in as the service account.`);
    } else {
      say(true, `Connected to ${settings.url}.`);
    }

    const filter = settings.userFilter.split("{username}").join(escapeFilter(username.trim()));
    const { searchEntries } = await client.search(settings.baseDn, {
      scope: "sub",
      filter,
      attributes: [settings.usernameAttribute, "memberOf", "cn"],
      sizeLimit: 2,
    });
    if (searchEntries.length === 0) {
      say(false, `No user matched ${filter} under ${settings.baseDn}.`);
      return { ok: false, reason: "unknown", message: "Unknown user." };
    }
    if (searchEntries.length > 1) {
      say(false, "More than one user matched. Make the user filter more specific.");
      return { ok: false, reason: "error", message: "More than one directory user matched." };
    }
    const entry = searchEntries[0];
    say(true, `Found ${entry.dn}.`);

    // The password check: sign in as the user.
    const userClient = await connect(settings);
    try {
      await userClient.bind(entry.dn, password);
    } catch (err) {
      if (err instanceof InvalidCredentialsError) {
        say(false, "The directory refused the password.");
        return { ok: false, reason: "password", message: "Wrong username or password." };
      }
      throw err;
    } finally {
      await userClient.unbind().catch(() => undefined);
    }
    say(true, "Password accepted.");

    const groups = await groupsOf(client, settings, entry);
    say(true, groups.length ? `Groups: ${groups.join("; ")}` : "The user is in no groups.");

    const { roleFromGroups } = await import("../users/group-roles.server.ts");
    const { roleName } = await import("../users/roles.server.ts");
    const role = await roleFromGroups(groups, "directory", sameDn);
    if (!role) {
      say(false, "None of these groups is in Groups and roles, so this user cannot sign in.");
      return {
        ok: false,
        reason: "group",
        message:
          "Your account is not allowed to use PortBee. Ask an admin to add you to the right group.",
      };
    }
    say(true, `Signs in with the role ${await roleName(role)}.`);
    const name = first(attr(entry, settings.usernameAttribute)) || username.trim();
    return { ok: true, username: name, dn: entry.dn, role, groups };
  } catch (err) {
    const text = describe(err);
    say(false, text);
    return {
      ok: false,
      reason: "error",
      message: "The directory could not be reached. Try again, or sign in with a local account.",
    };
  } finally {
    await client?.unbind().catch(() => undefined);
  }
}

/** The groups a user is in: memberOf, plus groups inside groups on Active Directory when asked. */
async function groupsOf(
  client: Client,
  settings: LdapSettings,
  entry: { dn: string } & Record<string, unknown>,
): Promise<string[]> {
  const groups = many(attr(entry, "memberOf"));
  if (settings.nested) {
    // Active Directory can list every group a user is in, including groups inside groups.
    try {
      const nested = await client.search(settings.baseDn, {
        scope: "sub",
        filter: `(member:1.2.840.113556.1.4.1941:=${escapeFilter(entry.dn)})`,
        attributes: ["dn"],
        sizeLimit: 500,
      });
      for (const group of nested.searchEntries)
        if (!groups.some((dn) => sameDn(dn, group.dn))) groups.push(group.dn);
    } catch {
      // Not Active Directory: direct groups only.
    }
  }
  return groups;
}

/** Connects and signs in as the service account (if there is one). */
async function serviceClient(settings: LdapSettings, bindPassword: string | null) {
  const client = await connect(settings);
  if (settings.bindDn) await client.bind(settings.bindDn, bindPassword ?? "");
  return client;
}

export type LdapLookup =
  { ok: true; dn: string; groups: string[] } | { ok: false; message: string };

/**
 * For "Who would get which role": finds a user with the service account and lists their groups,
 * without their password. Nobody is signed in.
 */
export async function ldapLookupUser(
  settings: LdapSettings,
  bindPassword: string | null,
  username: string,
): Promise<LdapLookup> {
  if (!username.trim() || username.length > 128) return { ok: false, message: "Enter a username." };
  let client: Client | null = null;
  try {
    client = await serviceClient(settings, bindPassword);
    const filter = settings.userFilter.split("{username}").join(escapeFilter(username.trim()));
    const { searchEntries } = await client.search(settings.baseDn, {
      scope: "sub",
      filter,
      attributes: ["memberOf"],
      sizeLimit: 2,
    });
    if (searchEntries.length === 0)
      return { ok: false, message: `No directory user is called ${username.trim()}.` };
    if (searchEntries.length > 1)
      return {
        ok: false,
        message: "More than one user matched. Make the user filter more specific.",
      };
    const entry = searchEntries[0];
    return { ok: true, dn: entry.dn, groups: await groupsOf(client, settings, entry) };
  } catch (err) {
    return { ok: false, message: describe(err) };
  } finally {
    await client?.unbind().catch(() => undefined);
  }
}

export type DirectoryGroup = { name: string; dn: string; description: string };

export const FIND_GROUPS_LIMIT = 50;

/** Finds directory groups whose name contains `query` (all groups when empty), for the group picker. */
export async function ldapFindGroups(
  settings: LdapSettings,
  bindPassword: string | null,
  query: string,
): Promise<{ ok: true; groups: DirectoryGroup[]; more: boolean } | { ok: false; message: string }> {
  const kinds =
    "(|(objectClass=group)(objectClass=groupOfNames)(objectClass=groupOfUniqueNames)(objectClass=posixGroup))";
  const text = query.trim().slice(0, 100);
  const filter = `(&${kinds}(cn=${text ? `*${escapeFilter(text)}*` : "*"}))`;
  let client: Client | null = null;
  try {
    client = await serviceClient(settings, bindPassword);
    const { searchEntries } = await client.search(settings.baseDn, {
      scope: "sub",
      filter,
      attributes: ["cn", "description"],
      sizeLimit: FIND_GROUPS_LIMIT + 1,
    });
    const groups = searchEntries
      .map((entry) => ({
        name: first(attr(entry, "cn")) || entry.dn,
        dn: entry.dn,
        description: first(attr(entry, "description")),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return {
      ok: true,
      groups: groups.slice(0, FIND_GROUPS_LIMIT),
      more: groups.length > FIND_GROUPS_LIMIT,
    };
  } catch (err) {
    return { ok: false, message: describe(err) };
  } finally {
    await client?.unbind().catch(() => undefined);
  }
}

/** For the Test button without a user: connect, sign in as the service account, read the base DN. */
export async function ldapCheckConnection(
  settings: LdapSettings,
  bindPassword: string | null,
): Promise<LdapTestStep[]> {
  const steps: LdapTestStep[] = [];
  let client: Client | null = null;
  try {
    client = await connect(settings);
    steps.push({
      ok: true,
      text: `Connected to ${settings.url}${settings.startTls ? " (StartTLS)" : ""}.`,
    });
    if (settings.bindDn) {
      await client.bind(settings.bindDn, bindPassword ?? "");
      steps.push({ ok: true, text: "Signed in as the service account." });
    }
    await client.search(settings.baseDn, {
      scope: "base",
      filter: "(objectClass=*)",
      attributes: ["dn"],
      sizeLimit: 1,
    });
    steps.push({ ok: true, text: `Can read ${settings.baseDn}.` });
  } catch (err) {
    steps.push({ ok: false, text: describe(err) });
  } finally {
    await client?.unbind().catch(() => undefined);
  }
  return steps;
}

function describe(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof InvalidCredentialsError)
    return "The service account was refused. Check its DN and password.";
  if (/ECONNREFUSED/.test(message)) return "Nothing answered at that address and port.";
  if (/ENOTFOUND|EAI_AGAIN/.test(message)) return "That server name could not be found (DNS).";
  if (/certificate|self.signed|unable to verify|CERT_/i.test(message)) {
    return `The server's certificate was not trusted (${message}). Paste your company CA certificate, or for a test only, turn off certificate checking.`;
  }
  if (/timeout|timed out|ETIMEDOUT/i.test(message)) return "The directory did not answer in time.";
  return message;
}
