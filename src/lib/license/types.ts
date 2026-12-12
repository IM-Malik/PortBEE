/**
 * What a license key says. The owner's issue script writes it; PortBee only reads it.
 * A limit of null means unlimited.
 */
export type LicensePayload = {
  /** Format version. */
  v: 1;
  /** Short random id, so a key can be found in the owner's issued list. */
  id: string;
  customer: string;
  /** "pro" or "enterprise". */
  plan: string;
  switches: number | null;
  subnets: number | null;
  /** Certificates and licenses tracked in Certs & Licenses. Missing: the plan's own limit. */
  renewals?: number | null;
  /** Buttons: how many buttons, and devices per button. Missing: the plan's own limits. */
  buttons?: number | null;
  buttonDevices?: number | null;
  /** Config Backups jobs (manual and scheduled together). Missing: the plan's own limit. */
  backupJobs?: number | null;
  /** Extra paid features this key turns on, on top of what its plan includes. */
  features: string[];
  /** YYYY-MM-DD */
  issued: string;
  /** YYYY-MM-DD. The key works through the end of this day (UTC). */
  expires: string;
  /** Early locked keys: the installation they work on (PCI-… / PBI-…), in plain sight. */
  install?: string;
  /**
   * The installation the key is locked to, as a salted one-way fingerprint (install-lock.mjs), so
   * the key doesn't give the ID away. Missing (and no `install`): it works on any installation.
   */
  lock?: string;
  /**
   * A developer key (made with `npm run license -- developer`): always locked to one installation,
   * and lets that installation use its license on builds that aren't official releases, such as one
   * built from the source on the owner's test server.
   */
  dev?: boolean;
};

/** The limits in force right now. null means unlimited. */
export type Limits = {
  /** For messages: "Community edition", "Pro license", "Enterprise license". */
  name: string;
  switches: number | null;
  subnets: number | null;
  /** Certificates plus licenses in Certs & Licenses. */
  renewals: number | null;
  /** Buttons in Buttons. */
  buttons: number | null;
  /** Devices one button may run on. */
  buttonDevices: number | null;
  /** Saved Config Backups jobs, manual and scheduled together. */
  backupJobs: number | null;
};

export type LicenseStatus =
  | { state: "none" }
  /** The saved key could not be read or its signature is wrong. Free limits apply. */
  | { state: "invalid"; error: string }
  | {
      /** active: more than 30 days left. expiring: 30 days or fewer. expired: free limits apply. */
      state: "active" | "expiring" | "expired";
      license: LicensePayload;
      /** The server's clock is more than two days behind the latest time PortBee has seen: dates count from that time. */
      clockBehind?: string;
      /** Whole days left (0 on the last day, negative once expired). */
      daysLeft: number;
    };

export type LicenseInfo = {
  status: LicenseStatus;
  limits: Limits;
  /** Paid features turned on right now (empty for the Community edition). */
  features: string[];
  /** This installation's ID, to send when ordering a key locked to it. */
  installId: string;
  /** How much is in use now, to show next to the limits. */
  usage: { switches: number; subnets: number; renewals: number; buttons: number };
  /** Official signed release, a modified/unsigned copy, or run from the source. */
  build: BuildInfo;
};

export type BuildInfo =
  | {
      state: "official";
      version: string;
      signedAt: string;
      released: string;
      line: "all" | "licensed";
    }
  /** `changed`: the first files that differ (admins only; empty for others). */
  | { state: "unofficial"; reason: string; changed: string[] }
  | { state: "development" }
  /** Not an official release, but allowed on this installation by its developer key. */
  | { state: "developer"; reason: string };

/** What a pasted key would change, shown before it is activated. */
export type LicenseChange = {
  /** new: no license yet. renewal: same plan, more time. upgrade / downgrade: different plan. same: this exact key is already active. */
  kind: "new" | "renewal" | "upgrade" | "downgrade" | "same" | "change";
  next: LicensePayload;
  current: LicensePayload | null;
  /** Days added (negative: the new key ends earlier than the current one). */
  daysDiff: number;
  /** Things the owner must confirm before activating (losing time, features or limits). */
  warnings: string[];
  /** Plain notes (another customer name, etc.). */
  notes: string[];
};

/** Days before expiry when the warning starts. */
export const WARN_DAYS = 30;
