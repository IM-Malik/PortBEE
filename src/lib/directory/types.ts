/** LDAP / Active Directory sign-in (Enterprise). */
export type LdapSettings = {
  enabled: boolean;
  /** ldaps://dc1.corp.local:636 (recommended) or ldap://dc1.corp.local:389 */
  url: string;
  /** Upgrade an ldap:// connection to TLS before sending passwords. */
  startTls: boolean;
  /** Check the server's TLS certificate. Turn off only for testing. */
  verifyCert: boolean;
  /** Optional CA certificate (PEM) for a company certificate authority. */
  caCert: string;
  /** Service account used to look users up, as a DN or user@domain. */
  bindDn: string;
  /** Whether a service account password is saved. The password itself never leaves the server. */
  hasBindPassword: boolean;
  /** Where to look for users, e.g. DC=corp,DC=local */
  baseDn: string;
  /** {username} is replaced with what the person typed. */
  userFilter: string;
  /** The attribute that holds the sign-in name, e.g. sAMAccountName or uid. */
  usernameAttribute: string;
  /** Also count groups inside groups (Active Directory only). */
  nested: boolean;
};

export const DEFAULT_LDAP: LdapSettings = {
  enabled: false,
  url: "ldaps://dc1.corp.local:636",
  startTls: false,
  verifyCert: true,
  caCert: "",
  bindDn: "",
  hasBindPassword: false,
  baseDn: "",
  userFilter: "(&(objectClass=user)(sAMAccountName={username}))",
  usernameAttribute: "sAMAccountName",
  nested: true,
};

export type LdapTestStep = { ok: boolean; text: string };
