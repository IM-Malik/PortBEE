/** Single sign-on with OpenID Connect: Microsoft Entra ID, Okta, Google Workspace, Keycloak… (Enterprise). */
export type SsoSettings = {
  enabled: boolean;
  /** Shown on the button: "Sign in with Microsoft". */
  label: string;
  /** Entra: https://login.microsoftonline.com/<tenant-id>/v2.0 · Okta: https://<org>.okta.com */
  issuer: string;
  clientId: string;
  /** Whether a client secret is saved. The secret itself never leaves the server. */
  hasClientSecret: boolean;
  /** PortBee's address as people open it, e.g. https://portbee.corp.local */
  baseUrl: string;
  scopes: string;
  /** Which claim becomes the PortBee username. */
  usernameClaim: string;
  /** Which claim lists the person's groups. */
  groupsClaim: string;
  /**
   * Let everyone the provider signs in use PortBee (with Entra: everyone in the tenant the issuer
   * names), with `everyoneRole`. Members of groups in Groups and roles still get their group's role.
   */
  allowEveryone: boolean;
  /** "viewer", "admin" or a custom role's id. */
  everyoneRole: string;
};

export const DEFAULT_SSO: SsoSettings = {
  enabled: false,
  label: "Microsoft",
  issuer: "",
  clientId: "",
  hasClientSecret: false,
  baseUrl: "",
  scopes: "openid profile email",
  usernameClaim: "preferred_username",
  groupsClaim: "groups",
  allowEveryone: false,
  everyoneRole: "viewer",
};

export function redirectUrl(baseUrl: string): string {
  return `${baseUrl.trim().replace(/\/+$/, "")}/sso/callback`;
}

/** What Test SSO sign-in shows: what the provider sent, and the role it would give. */
export type SsoTestReport = {
  /** Would this account be let in? */
  ok: boolean;
  /** Why not, when not. */
  message: string | null;
  username: string | null;
  roleName: string | null;
  /** How the role was decided, in a sentence. */
  decided: string | null;
  groupsClaim: string;
  /** Each group sent, with the name it has in Groups and roles when it is listed there. */
  groups: { id: string; label: string | null; listed: boolean }[];
  roles: string[];
  tooManyGroups: boolean;
  tenant: string | null;
  claimNames: string[];
  /** Advice for what the report shows (no groups sent, roles instead of groups…). */
  hints: string[];
};
