import path from "node:path";
import { open, seal } from "../crypto/secret-box.server.ts";
import { DEFAULT_SSO, type SsoSettings } from "./types.ts";
import { readJsonFile, withFileLock, writeJsonFile } from "../files/json-file.server.ts";

/** SSO settings live next to the LDAP ones in data/auth-settings.json. The client secret is encrypted. */
type Stored = {
  sso?: Partial<SsoSettings> & { clientSecret?: string | null };
  [other: string]: unknown;
};

const file = () => path.join(process.cwd(), "data", "auth-settings.json");

/** No file yet: no settings. A file that can't be read throws, so a save never replaces it. */
async function read(): Promise<Stored> {
  return readJsonFile<Stored>(file(), () => ({}));
}

async function write(next: Stored) {
  await writeJsonFile(file(), next, { mode: 0o600 });
}

export async function loadSso(): Promise<SsoSettings> {
  // adminGroups and viewerGroups moved to Groups and roles.
  const {
    clientSecret,
    adminGroups: _a,
    viewerGroups: _v,
    ...rest
  } = ((await read()).sso ?? {}) as NonNullable<Stored["sso"]> & {
    adminGroups?: unknown;
    viewerGroups?: unknown;
  };
  return { ...DEFAULT_SSO, ...rest, hasClientSecret: Boolean(clientSecret) };
}

export async function ssoClientSecret(): Promise<string | null> {
  const sealed = (await read()).sso?.clientSecret;
  return sealed ? open(sealed) : null;
}

/** HTTP is accepted only for local testing, never for a real identity provider. */
export function allowHttp(): boolean {
  return process.env.PORTBEE_SSO_ALLOW_HTTP === "1";
}

/** `clientSecret`: a new secret, "" to keep the saved one, null to remove it. */
export async function saveSso(
  next: Omit<SsoSettings, "hasClientSecret">,
  clientSecret: string | null,
): Promise<SsoSettings> {
  const issuer = next.issuer.trim().replace(/\/+$/, "");
  const baseUrl = next.baseUrl.trim().replace(/\/+$/, "");
  if (next.enabled) {
    const https = (url: string) =>
      /^https:\/\//i.test(url) || (allowHttp() && /^http:\/\//i.test(url));
    if (!https(issuer)) throw new Error("The issuer must be an https:// address.");
    if (!https(baseUrl))
      throw new Error(
        "PortBee's address must be https:// (identity providers only send people back to HTTPS).",
      );
    if (!next.clientId.trim()) throw new Error("Enter the client ID (application ID).");
    if (!next.usernameClaim.trim()) throw new Error("Enter the username claim.");
    const { loadGroupRoles } = await import("../users/group-roles.server.ts");
    const { rowsFor } = await import("../users/group-roles.ts");
    if (!next.allowEveryone && !rowsFor(await loadGroupRoles(), "sso").length) {
      throw new Error(
        "Add at least one SSO group in Groups and roles (below), or let everyone from the provider sign in. Otherwise nobody could sign in.",
      );
    }
    if (next.allowEveryone) {
      const { roleExists } = await import("../users/roles.server.ts");
      if (next.everyoneRole === "owner" || !(await roleExists(next.everyoneRole))) {
        throw new Error("Choose the role everyone else signs in with.");
      }
    }
    // Everyone from a multi-tenant address would be every Microsoft account in the world.
    if (
      next.allowEveryone &&
      /login\.microsoftonline\.com\/(common|organizations|consumers)(\/|$)/i.test(issuer)
    ) {
      throw new Error(
        "To let everyone sign in, the issuer must name your own tenant: https://login.microsoftonline.com/<tenant-id>/v2.0.",
      );
    }
  }
  // One change to auth-settings.json at a time (the directory settings are in it too).
  await withFileLock(file(), async () => {
    const stored = await read();
    const sealed =
      clientSecret === null
        ? null
        : clientSecret
          ? seal(clientSecret)
          : (stored.sso?.clientSecret ?? null);
    await write({
      ...stored,
      sso: {
        ...next,
        issuer,
        baseUrl,
        label: next.label.trim() || "SSO",
        clientId: next.clientId.trim(),
        scopes: next.scopes.trim() || "openid profile email",
        usernameClaim: next.usernameClaim.trim(),
        groupsClaim: next.groupsClaim.trim() || "groups",
        allowEveryone: Boolean(next.allowEveryone),
        everyoneRole: next.everyoneRole,
        clientSecret: sealed,
      },
    });
  });
  return loadSso();
}
