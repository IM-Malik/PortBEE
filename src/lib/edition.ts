import type { Limits } from "./license/types.ts";

/**
 * Limits of the free Community edition. A valid license key raises them (see src/lib/license).
 * Every limit check in the app goes through the helpers below.
 */
export const FREE_LIMITS: Limits = {
  name: "Community edition",
  /** Devices in the shared device list (switches, firewalls, wireless controllers). Stored as "switches" so issued keys keep working. */
  switches: 10,
  /** Subnets in IPAM, nested or not, counted in total. */
  subnets: 25,
  /** Certificates and licenses in Certs & Licenses, counted together. */
  renewals: 25,
  /** Buttons in Buttons. */
  buttons: 10,
  /** Devices one button may run on. */
  buttonDevices: 10,
  /** Saved Config Backups jobs: none. "Back up now" with ticked devices is free. */
  backupJobs: 0,
};

/**
 * Limits each plan has that are not written into its keys, so keys sold before a limit existed
 * get it too. A key can still set its own (null: unlimited). An unknown plan gets no limit.
 */
export const PLAN_LIMITS: Record<
  string,
  Pick<Limits, "renewals" | "buttons" | "buttonDevices" | "backupJobs">
> = {
  pro: { renewals: 250, buttons: 50, buttonDevices: 50, backupJobs: 15 },
  enterprise: { renewals: null, buttons: null, buttonDevices: null, backupJobs: null },
};

/**
 * Where customers go to buy or renew a license, shown on the License page.
 * Leave empty to hide the line. Example: "sales@example.com" or "https://example.com/buy".
 */
export const LICENSE_CONTACT = "info@portbee.dev";

/**
 * Where releases are published (GitHub owner/repo): npm run release uploads there, and Settings →
 * Updates reads the newest list from it. Set to the public releases repo before publishing; while the
 * repo is private, Check for updates can't reach it (Upload update file still works).
 */
export const RELEASES_REPO = "IM-Malik/PortBEE";
/** The list of releases Check for updates reads (PORTBEE_UPDATES_URL overrides it, for testing). */
export const UPDATES_URL = `https://github.com/${RELEASES_REPO}/releases/latest/download/releases.json`;

/**
 * Paid features. A license turns them on; the Community edition has none.
 * The audit log is recorded and shown in every edition; on Community only its last
 * COMMUNITY_AUDIT_DAYS days can be seen. "audit-log" unlocks the whole history.
 */
export const FEATURES = {
  roles: "roles",
  audit: "audit-log",
  /** Teams and Slack alerts for certificates and licenses that end soon. */
  alerts: "chat-alerts",
  scheduledBackups: "scheduled-backups",
  backupCommands: "custom-backup-commands",
  /** "Copy to a server", now part of Data storage (storage). Kept so keys that name it still read. */
  remoteCopy: "remote-copy",
  storage: "external-storage",
  ldap: "ldap",
  sso: "sso",
  /** The Advanced settings section in tools (scan methods, ping options, switches at once…). */
  advanced: "advanced-settings",
} as const;
export type Feature = (typeof FEATURES)[keyof typeof FEATURES];

const PRO_FEATURES: Feature[] = [
  FEATURES.roles,
  FEATURES.audit,
  FEATURES.alerts,
  FEATURES.scheduledBackups,
  FEATURES.backupCommands,
  FEATURES.remoteCopy,
  FEATURES.storage,
  FEATURES.advanced,
];

/**
 * What each plan includes. Kept in the app (not only in the key), so a customer gets new
 * features of their plan as soon as they update PortBee. A key can still add extra features.
 */
export const PLAN_FEATURES: Record<string, Feature[]> = {
  pro: PRO_FEATURES,
  enterprise: [...PRO_FEATURES, FEATURES.ldap, FEATURES.sso],
};

/** Without the audit-log feature, the audit log shows only the entries of the last this many days. */
export const COMMUNITY_AUDIT_DAYS = 30;

/** Which plan to mention when a feature is locked. */
export function planFor(feature: Feature): "Pro" | "Enterprise" {
  return PRO_FEATURES.includes(feature) ? "Pro" : "Enterprise";
}

/** True when one more item fits. null means unlimited. */
export function hasRoom(limit: number | null, count: number): boolean {
  return limit === null || count < limit;
}

/**
 * The items that work: the first `limit`, in saved order. Items past it (left over from an ended
 * license, or added to the data files by hand) stay saved and visible, but are read-only and are
 * never scanned, backed up, checked or alerted on. The server and the pages both use this, so they
 * always agree on which items are locked.
 */
export function withinLimit<T>(items: T[], limit: number | null): T[] {
  return limit === null ? items : items.slice(0, limit);
}

/** True when the item at this position (0-based, saved order) is past the limit. */
export function isLocked(index: number, limit: number | null): boolean {
  return limit !== null && index >= limit;
}

export function lockedMessage(what: string, limits: Limits): string {
  return `${what} is over the ${limits.name} limit, so it is read-only. Renew or upgrade the license, or remove other items to unlock it.`;
}

export function switchLimitMessage(limits: Limits): string {
  return `The ${limits.name} allows up to ${limits.switches} devices. Remove a device to add another.`;
}

export function subnetLimitMessage(limits: Limits): string {
  return `The ${limits.name} allows up to ${limits.subnets} networks in IPAM (subnets inside them count too). Delete one to add another.`;
}

export function buttonLimitMessage(limits: Limits): string {
  return `The ${limits.name} allows up to ${limits.buttons} buttons. Delete a button to make another.`;
}

export function buttonDevicesMessage(limits: Limits): string {
  return `The ${limits.name} allows up to ${limits.buttonDevices} devices per button.`;
}

export function backupJobLimitMessage(limits: Limits): string {
  return limits.backupJobs === 0
    ? "Saved backup jobs need PortBee Pro or Enterprise. Back up now works without one."
    : `The ${limits.name} allows up to ${limits.backupJobs} backup jobs. Delete one to add another.`;
}

export function renewalLimitMessage(limits: Limits): string {
  return `The ${limits.name} allows up to ${limits.renewals} certificates and licenses together. Remove one to add another.`;
}
