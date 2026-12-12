import type { ScanMethods } from "../scan/methods.ts";

export type IpamHost = {
  ip: string;
  status: "up" | "down";
  hostname: string | null;
  mac: string | null;
  /** When this address was last checked. */
  seenAt: string;
  /** When this address last answered a ping. Older saved data may not have it. */
  lastUpAt?: string | null;
  /** What found it in the last scan where it was up: "ICMP", "TCP 443", "UDP 53" or "ARP". */
  foundBy?: string | null;
};

/** What a person wrote about one address. */
export type IpamAddress = {
  note: string;
  /** Reserved addresses count as used even when nothing answers on them. */
  reserved: boolean;
  /**
   * A critical device (Pro and Enterprise): checked on its own every few minutes, with a Teams or
   * Slack alert when it goes down. Unticking it stops its checks and alerts.
   */
  critical?: boolean;
};

/** What changed between the previous scan and the latest one. */
export type IpamChanges = {
  /** When the previous scan happened. */
  since: string;
  appeared: string[];
  disappeared: string[];
};

export type IpamNet = {
  id: string;
  cidr: string;
  name: string;
  vlan: string;
  parentId: string | null;
  scannedAt: string | null;
  hosts: IpamHost[];
  addresses?: Record<string, IpamAddress>;
  changes?: IpamChanges | null;
  /** This network's own scan methods (Advanced settings); none: the IPAM default. */
  methods?: ScanMethods | null;
};

/** IPAM's scan settings, for the Advanced settings section. */
export type IpamScanSettings = {
  /** How every network without its own methods is scanned. */
  methods: ScanMethods;
  /** The license includes Advanced settings; without it every scan is ping only. */
  licensed: boolean;
  /** The switches asked for ARP (the first two on the Devices page that support it). */
  core: { name: string; ip: string }[];
};

/** How often a scan schedule runs. Times are the server's. */
export type ScanEvery =
  /** Every `hours` hours, at `minute` past the hour, counted from midnight. */
  | { kind: "hours"; hours: 1 | 2 | 3 | 4 | 6 | 8 | 12; minute: number }
  /** Every day at "HH:MM". */
  | { kind: "daily"; time: string }
  /** Every week on `weekday` (0 = Sunday) at "HH:MM". */
  | { kind: "weekly"; weekday: number; time: string };

/** What the last run of a scan schedule did. */
export type ScanRunResult = {
  at: string;
  finishedAt: string | null;
  /** Subnets scanned without an error, and how many addresses answered across them. */
  scanned: number;
  up: number;
  failed: { cidr: string; error: string }[];
  /** Subnets chosen for the schedule that were deleted since. */
  missing: number;
  how: "scheduled" | "manual";
};

/** A set of subnets scanned on their own on a schedule. Free in every edition. */
export type ScanSchedule = {
  id: string;
  name: string;
  /** The subnets it scans, by id. Deleted subnets are skipped and counted as missing. */
  subnetIds: string[];
  every: ScanEvery;
  enabled: boolean;
  /** When it last ran on its schedule; switching it on sets this to now, so a slot already past is not run. */
  lastScheduledRun: string | null;
  lastRun: ScanRunResult | null;
  createdBy: string | null;
  createdAt: string;
};

export const SCAN_HOURS = [1, 2, 3, 4, 6, 8, 12] as const;
