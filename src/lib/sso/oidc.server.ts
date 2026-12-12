import * as oidc from "openid-client";
import { allowHttp } from "./settings.server.ts";
import { redirectUrl, type SsoSettings } from "./types.ts";

/** What has to be remembered between sending someone to the provider and them coming back. */
export type Pending = { state: string; nonce: string; verifier: string };

/** What the provider sent about the person, for Test SSO sign-in. Never a token. */
export type SsoSeen = {
  username: string | null;
  /** The claim read for groups, and what was in it. */
  groupsClaim: string;
  groups: string[];
  /** Entra app roles (the "roles" claim), when sent. */
  roles: string[];
  /** The provider left the groups out because there were too many (Entra: over 200). */
  tooManyGroups: boolean;
  /** Entra: the tenant (tid) the account signed in from. */
  tenant: string | null;
  /** Every claim name in the ID token (names only), to spot a misnamed claim. */
  claimNames: string[];
};

export type SsoResult =
  | { ok: true; username: string; role: string; groups: string[]; seen: SsoSeen }
  /** username: who tried, when the provider said (for the audit log). */
  | { ok: false; message: string; username?: string; logged?: string; seen?: SsoSeen };

async function configFor(settings: SsoSettings, secret: string | null) {
  return oidc.discovery(
    new URL(settings.issuer),
    settings.clientId,
    secret ?? undefined,
    // Without a secret, a public client using PKCE only.
    secret ? undefined : oidc.None(),
    { execute: allowHttp() ? [oidc.allowInsecureRequests] : [], timeout: 10 },
  );
}

/** The provider's sign-in address to send the browser to, and what to remember until it comes back. */
export async function beginSignIn(
  settings: SsoSettings,
  secret: string | null,
  /** Test SSO sign-in: let the admin pick which account to sign in with. */
  chooseAccount = false,
): Promise<{ url: string; pending: Pending }> {
  const config = await configFor(settings, secret);
  const verifier = oidc.randomPKCECodeVerifier();
  const pending: Pending = { state: oidc.randomState(), nonce: oidc.randomNonce(), verifier };
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: redirectUrl(settings.baseUrl),
    scope: settings.scopes,
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: "S256",
    state: pending.state,
    nonce: pending.nonce,
    ...(chooseAccount ? { prompt: "select_account" } : {}),
  });
  return { url: url.href, pending };
}

function claimText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Checks the provider's answer (state, PKCE, nonce, ID token signature) and works out the role. */
export async function finishSignIn(
  settings: SsoSettings,
  secret: string | null,
  callbackUrl: string,
  pending: Pending,
): Promise<SsoResult> {
  const config = await configFor(settings, secret);
  const returned = new URL(callbackUrl);
  // The provider must have sent the person back to the registered address, not somewhere else.
  const expected = new URL(redirectUrl(settings.baseUrl));
  const current = new URL(expected.href);
  current.search = returned.search;
  const error = returned.searchParams.get("error");
  if (error)
    return {
      ok: false,
      message: `The sign-in provider said: ${returned.searchParams.get("error_description") || error}`,
    };

  const tokens = await oidc.authorizationCodeGrant(config, current, {
    pkceCodeVerifier: pending.verifier,
    expectedState: pending.state,
    expectedNonce: pending.nonce,
    idTokenExpected: true,
  });
  const claims = tokens.claims();
  if (!claims) return { ok: false, message: "The provider did not send an ID token." };

  const username = claimText(claims[settings.usernameClaim]);
  const raw = claims[settings.groupsClaim];
  const groups = Array.isArray(raw)
    ? raw.map((item) => String(item))
    : typeof raw === "string"
      ? [raw]
      : [];
  const seen: SsoSeen = {
    username: username || null,
    groupsClaim: settings.groupsClaim,
    groups,
    roles: Array.isArray(claims.roles) ? claims.roles.map(String) : [],
    tooManyGroups: Boolean((claims._claim_names as Record<string, unknown> | undefined)?.groups),
    tenant: claimText(claims.tid) || null,
    claimNames: Object.keys(claims).sort(),
  };
  if (!username)
    return {
      ok: false,
      message: `The provider did not send the "${settings.usernameClaim}" claim.`,
      seen,
    };

  // Too many groups to list: only a problem when sign-in depends on groups.
  if (
    groups.length === 0 &&
    !settings.allowEveryone &&
    (claims._claim_names as Record<string, unknown> | undefined)?.groups
  ) {
    return {
      ok: false,
      message:
        "You are in too many groups for the provider to list them. Ask an admin to send only the groups assigned to PortBee.",
      username,
      seen,
    };
  }
  const { roleFromGroups } = await import("../users/group-roles.server.ts");
  const { roleExists } = await import("../users/roles.server.ts");
  // A listed group's role first; otherwise, when everyone from the provider may sign in, theirs.
  const everyone =
    settings.allowEveryone && (await roleExists(settings.everyoneRole))
      ? settings.everyoneRole
      : null;
  const role =
    (await roleFromGroups(groups, "sso", (a, b) => a.toLowerCase() === b.toLowerCase())) ??
    everyone;
  if (!role) {
    return {
      ok: false,
      username,
      seen,
      message:
        "Your account is not allowed to use PortBee. Ask an admin to add you to the right group.",
      // For the audit log: what the provider sent, to compare with the groups in Settings → Sign-in.
      logged: groups.length
        ? `groups received: ${groups.slice(0, 20).join(", ")}${groups.length > 20 ? ` and ${groups.length - 20} more` : ""}; none is in Settings → Sign-in → Groups and roles`
        : Array.isArray(claims.roles) && claims.roles.length
          ? `the provider sent no "${settings.groupsClaim}" claim, but sent "roles": ${claims.roles.slice(0, 20).map(String).join(", ")} (Entra's "Emit groups as role claims" is on: turn it off, or set Groups claim to roles)`
          : `the provider sent no "${settings.groupsClaim}" claim (Entra: Token configuration → Add groups claim, ticked for the ID token)`,
    };
  }
  return { ok: true, username, role, groups, seen };
}

/** For the Test button: can PortBee read the provider's settings? */
export async function checkProvider(
  settings: SsoSettings,
  secret: string | null,
): Promise<{ ok: boolean; text: string }[]> {
  try {
    const config = await configFor(settings, secret);
    const meta = config.serverMetadata();
    return [
      { ok: true, text: `Found the provider at ${meta.issuer}.` },
      { ok: true, text: `Sign-in page: ${meta.authorization_endpoint}` },
      {
        ok: true,
        text: `Register this redirect address with the provider: ${redirectUrl(settings.baseUrl)}`,
      },
    ];
  } catch (err) {
    return [
      {
        ok: false,
        text: `Could not read the provider's settings from ${settings.issuer}: ${err instanceof Error ? err.message : err}`,
      },
    ];
  }
}

/** Plain advice for the provider errors people hit while setting up single sign-on. */
const HINTS: [RegExp, string][] = [
  [
    /AADSTS7000215|AADSTS7000222|invalid_client/i,
    "The client secret is wrong or expired. In Entra, Certificates & secrets: create a new secret and paste its Value (not its Secret ID) in Settings → Sign-in.",
  ],
  [
    /AADSTS9002327/,
    "The redirect address is registered as a single-page application. In Entra, Authentication: register it under Web instead.",
  ],
  [
    /AADSTS50011|redirect_uri/i,
    "The redirect address doesn't match the one registered with the provider. Copy it from Settings → Sign-in exactly.",
  ],
  [
    /AADSTS700016|unauthorized_client/i,
    "The client ID (application ID) isn't known to the provider, or belongs to another tenant.",
  ],
  [
    /AADSTS54005|AADSTS70008|invalid_grant/i,
    "The sign-in took too long or was already used. Start again from the sign-in page.",
  ],
  [
    /\biss\b|issuer/i,
    "The issuer doesn't match. For Entra use https://login.microsoftonline.com/<tenant-id>/v2.0 with your Directory (tenant) ID.",
  ],
  [
    /\b(iat|exp|nbf)\b|timestamp/i,
    "This server's clock is off. Set its date and time correctly (NTP), then try again.",
  ],
];

/**
 * What went wrong in a sign-in, from an openid-client error: the provider's own error and
 * description when it sent one (Entra: "AADSTS7000215: Invalid client secret…"), and the causes
 * underneath. `hint` is advice for the person setting it up, when the error is a known one.
 */
export function explainSsoError(err: unknown): { detail: string; hint: string | null } {
  const parts: string[] = [];
  let current: unknown = err;
  for (let depth = 0; current && depth < 5; depth++) {
    const item = current as {
      message?: unknown;
      error?: unknown;
      error_description?: unknown;
      code?: unknown;
      cause?: unknown;
    };
    if (typeof item.error === "string")
      parts.push(
        typeof item.error_description === "string"
          ? `${item.error}: ${item.error_description}`
          : item.error,
      );
    else if (typeof item.message === "string" && item.message) parts.push(item.message);
    current = item.cause && item.cause !== current ? item.cause : null;
  }
  const detail =
    [...new Set(parts)].join(" · ").replace(/\s+/g, " ").slice(0, 600) || "unknown error";
  const hint = HINTS.find(([pattern]) => pattern.test(detail))?.[1] ?? null;
  return { detail, hint };
}
