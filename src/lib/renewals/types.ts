/**
 * Certs & Licenses: certificates, hardware licenses and support contracts with an end date,
 * plus the companies they are renewed with. Only public certificate data is ever stored.
 */

/** A company you renew with. The tables show only the name; the rest is revealed on click. */
export type RenewCompany = {
  id: string;
  name: string;
  contact: string;
  email: string;
  phone: string;
  website: string;
  /** Your account or customer number with them. */
  account: string;
  address: string;
  notes: string;
  updated: string;
};

/** The public key of a certificate, enough to check a private key against it in the browser. */
export type PublicKeyInfo =
  | { kty: "RSA"; n: string; e: string; bits: number }
  | { kty: "EC"; crv: string; x: string; y: string }
  | { kty: "OKP"; crv: string; x: string }
  | { kty: "other"; label: string };

/** What a public certificate says, read from a file or a site. */
export type CertDetails = {
  /** The common name, or the first other name. */
  commonName: string;
  /** DNS names and IP addresses it is valid for. */
  names: string[];
  issuer: string;
  /** YYYY-MM-DD */
  issued: string;
  /** YYYY-MM-DD */
  expires: string;
  /** Exact end time, ISO. */
  expiresAt: string;
  serial: string;
  /** SHA-256, colon separated. */
  fingerprint: string;
  /** "RSA 2048", "EC P-256" ... */
  keyLabel: string;
  publicKey: PublicKeyInfo;
  selfSigned: boolean;
  /** The certificate itself, PEM. Public. */
  pem: string;
};

export type SiteCheck = {
  at: string;
  ok: boolean;
  /** Why it failed, or why the site's certificate is not trusted. */
  message: string | null;
};

export type CertItem = {
  id: string;
  name: string;
  /** What it is for: a domain, an application, a VPN ... */
  appliesTo: string;
  /** Where it is installed (server, appliance). */
  installedOn: string;
  /** YYYY-MM-DD */
  expires: string;
  issuer: string;
  companyId: string | null;
  notes: string;
  /** From a file or a site; null when typed in by hand. */
  details: CertDetails | null;
  /** host:port to re-read the certificate from every day. */
  site: { host: string; port: number } | null;
  lastCheck: SiteCheck | null;
  updated: string;
};

export const LICENSE_KINDS = [
  { id: "hardware", label: "Hardware license" },
  { id: "support", label: "Support contract" },
  { id: "subscription", label: "Subscription" },
  { id: "software", label: "Software license" },
] as const;
export type LicenseKind = (typeof LICENSE_KINDS)[number]["id"];

export type LicenseItem = {
  id: string;
  /** Product or service: "FortiCare 24x7", "DNA Advantage" ... */
  name: string;
  kind: LicenseKind;
  vendor: string;
  /** Which device, site or system it covers. */
  appliesTo: string;
  /** Serial numbers it covers, one or more. */
  serial: string;
  /** Contract or license number. */
  contract: string;
  quantity: string;
  /** YYYY-MM-DD or "" */
  starts: string;
  /** YYYY-MM-DD */
  expires: string;
  companyId: string | null;
  notes: string;
  updated: string;
};

export type AlertInfo = {
  /** A webhook is saved. The address itself never goes back to the browser. */
  configured: boolean;
  kind: "teams" | "slack" | "other" | null;
  /** Host of the webhook, to recognise it. */
  host: string | null;
  lastSent: string | null;
  lastError: string | null;
  /** The license includes Teams / Slack alerts (Pro and Enterprise). Without it nothing is sent. */
  on: boolean;
  /** The banner everyone sees on the website. */
  banner: { on: boolean; days: number };
};

export type RenewalsView = {
  certs: CertItem[];
  licenses: LicenseItem[];
  companies: RenewCompany[];
  /** null: unlimited. */
  limit: number | null;
  limitName: string;
  alerts: AlertInfo;
};
