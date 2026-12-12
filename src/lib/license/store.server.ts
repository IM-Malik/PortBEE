import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { FREE_LIMITS, PLAN_FEATURES, PLAN_LIMITS, type Feature } from "../edition.ts";
import { LICENSE_PUBLIC_KEY } from "./public-key.ts";
import type { LicenseChange, LicensePayload, LicenseStatus, Limits } from "./types.ts";
import { licenseNow } from "./clock.server.ts";
import { installId, wrongInstall } from "./install.server.ts";
import { keysRefused, outsideWindow } from "./official.server.ts";
import { licenseState, verifyLicenseKey } from "./verify.server.ts";

const filePath = () => path.join(process.cwd(), "data", "license.key");

// Tests pass their own key pair. The app always uses the built-in public key.
let publicKey = LICENSE_PUBLIC_KEY;
export function setPublicKeyForTests(pem: string) {
  publicKey = pem;
  cached = null;
}

// The key file is read again only when it changes on disk.
let cached: { mtime: number; verified: ReturnType<typeof verifyLicenseKey> | null } | null = null;

async function readVerified() {
  let mtime: number;
  try {
    mtime = (await stat(filePath())).mtimeMs;
  } catch {
    cached = null;
    return null;
  }
  if (cached?.mtime === mtime) return cached.verified;
  const text = (await readFile(filePath(), "utf8")).trim();
  const verified = text ? verifyLicenseKey(text, publicKey) : null;
  cached = { mtime, verified };
  return verified;
}

/** The saved key's details when it is genuine (whether or not it counts here), for Settings → Updates. */
export async function readLicenseFile(): Promise<LicensePayload | null> {
  const verified = await readVerified();
  return verified?.ok ? verified.license : null;
}

/**
 * The time license dates are counted from. The real clock goes through the clock guard (a clock
 * turned back can't keep an expired key working). A date far from the clock, as tests pass, is
 * taken as given.
 */
async function countingFrom(now?: Date): Promise<{ now: Date; behind: string | null }> {
  if (now && Math.abs(now.getTime() - Date.now()) > 60_000) return { now, behind: null };
  return licenseNow();
}

export async function getLicenseStatus(now?: Date): Promise<LicenseStatus> {
  const verified = await readVerified();
  if (!verified) return { state: "none" };
  if (!verified.ok) return { state: "invalid", error: verified.error };
  // A modified copy (or one that isn't a signed release) gets the Community limits.
  // A developer key may run on an unofficial build (still only on its own installation, checked next).
  const refused = verified.license.dev ? null : keysRefused();
  if (refused) return { state: "invalid", error: refused };
  // A key locked to another installation (copied from another server) gives the free limits.
  const elsewhere = wrongInstall(verified.license, await installId());
  if (elsewhere) return { state: "invalid", error: elsewhere };
  // A version released after the key ended: not covered (the maintenance window).
  const outside = outsideWindow(verified.license);
  if (outside) return { state: "invalid", error: outside };
  const clock = await countingFrom(now);
  const status = licenseState(verified.license, clock.now);
  return clock.behind && status.state !== "none" && status.state !== "invalid"
    ? { ...status, clockBehind: clock.behind }
    : status;
}

/** The limits in force now: the license's while it is valid, the free ones otherwise. */
export async function currentLimits(now?: Date): Promise<Limits> {
  return limitsFor(await getLicenseStatus(now));
}

export function limitsFor(status: LicenseStatus): Limits {
  if (status.state !== "active" && status.state !== "expiring") return FREE_LIMITS;
  const { license } = status;
  const plan = PLAN_LIMITS[license.plan];
  return {
    name: `${planName(license)} license`,
    switches: license.switches,
    subnets: license.subnets,
    renewals: license.renewals !== undefined ? license.renewals : (plan?.renewals ?? null),
    buttons: license.buttons !== undefined ? license.buttons : (plan?.buttons ?? null),
    buttonDevices:
      license.buttonDevices !== undefined ? license.buttonDevices : (plan?.buttonDevices ?? null),
    backupJobs: license.backupJobs !== undefined ? license.backupJobs : (plan?.backupJobs ?? null),
  };
}

/** Paid features turned on by the license in force (none when free, expired or invalid). */
export function featuresFor(status: LicenseStatus): string[] {
  if (status.state !== "active" && status.state !== "expiring") return [];
  const { license } = status;
  return [...new Set([...(PLAN_FEATURES[license.plan] ?? []), ...license.features])];
}

export async function hasFeature(feature: Feature, now?: Date): Promise<boolean> {
  return featuresFor(await getLicenseStatus(now)).includes(feature);
}

/** Throws a clear message when the license does not include a feature. */
export async function requireFeature(feature: Feature, what: string): Promise<void> {
  if (await hasFeature(feature)) return;
  const { planFor } = await import("../edition.ts");
  throw new Error(`${what} needs a ${planFor(feature)} license.`);
}

export function planName(license: LicensePayload): string {
  return license.plan.charAt(0).toUpperCase() + license.plan.slice(1);
}

const RANK: Record<string, number> = { pro: 1, enterprise: 2 };
const DAY_MS = 86_400_000;

function limitText(value: number | null) {
  return value === null ? "unlimited" : String(value);
}

/** Lower than before? null (unlimited) is the highest. */
function lower(next: number | null, current: number | null) {
  if (current === null) return next !== null;
  return next !== null && next < current;
}

/** What replacing the current license with `next` would do. Pure, so it can be tested. */
export function describeChange(
  next: LicensePayload,
  current: LicensePayload | null,
  currentExpired: boolean,
): LicenseChange {
  const warnings: string[] = [];
  const notes: string[] = [];
  if (!current) return { kind: "new", next, current: null, daysDiff: 0, warnings, notes };
  if (current.id === next.id) return { kind: "same", next, current, daysDiff: 0, warnings, notes };

  const daysDiff = Math.round((Date.parse(next.expires) - Date.parse(current.expires)) / DAY_MS);
  const rankDiff = (RANK[next.plan] ?? 0) - (RANK[current.plan] ?? 0);
  const kind =
    rankDiff > 0 ? "upgrade" : rankDiff < 0 ? "downgrade" : daysDiff > 0 ? "renewal" : "change";

  if (!currentExpired && daysDiff < 0) {
    warnings.push(
      `This key ends on ${next.expires}, ${-daysDiff} days before your current license (${current.expires}). Those days would be lost.`,
    );
  }
  if (rankDiff < 0)
    warnings.push(
      `This key is a ${next.plan} license; you have ${current.plan} now. Features only in ${current.plan} would turn off.`,
    );
  if (lower(next.switches, current.switches)) {
    warnings.push(
      `Switch limit goes down from ${limitText(current.switches)} to ${limitText(next.switches)}.`,
    );
  }
  if (lower(next.subnets, current.subnets)) {
    warnings.push(
      `IPAM subnet limit goes down from ${limitText(current.subnets)} to ${limitText(next.subnets)}.`,
    );
  }
  if (next.customer.trim().toLowerCase() !== current.customer.trim().toLowerCase()) {
    notes.push(`This key is for "${next.customer}"; the current one is for "${current.customer}".`);
  }
  return { kind, next, current, daysDiff, warnings, notes };
}

/** Checks a pasted key and says what activating it would change. Saves nothing. */
export async function previewLicense(key: string, now?: Date): Promise<LicenseChange> {
  const verified = verifyLicenseKey(key.replace(/\s+/g, ""), publicKey);
  if (!verified.ok) throw new Error(verified.error);
  // A developer key may run on an unofficial build (still only on its own installation, checked next).
  const refused = verified.license.dev ? null : keysRefused();
  if (refused) throw new Error(refused);
  const elsewhere = wrongInstall(verified.license, await installId());
  if (elsewhere) throw new Error(elsewhere);
  const outside = outsideWindow(verified.license);
  if (outside) throw new Error(outside);
  if (licenseState(verified.license, (await countingFrom(now)).now).state === "expired")
    throw new Error(`This license key expired on ${verified.license.expires}.`);
  const status = await getLicenseStatus(now);
  const current =
    status.state === "active" || status.state === "expiring" || status.state === "expired"
      ? status.license
      : null;
  return describeChange(verified.license, current, status.state === "expired");
}

/**
 * Checks a key and, if it is good, saves it as this server's license (replacing the old one).
 * A key that would lose time, features or limits needs `confirmed`, after the owner saw the warnings.
 */
export async function installLicense(
  key: string,
  now?: Date,
  confirmed = true,
): Promise<LicenseStatus> {
  const clean = key.replace(/\s+/g, "");
  const verified = verifyLicenseKey(clean, publicKey);
  if (!verified.ok) throw new Error(verified.error);
  // A developer key may run on an unofficial build (still only on its own installation, checked next).
  const refused = verified.license.dev ? null : keysRefused();
  if (refused) throw new Error(refused);
  const elsewhere = wrongInstall(verified.license, await installId());
  if (elsewhere) throw new Error(elsewhere);
  const outside = outsideWindow(verified.license);
  if (outside) throw new Error(outside);
  const status = licenseState(verified.license, (await countingFrom(now)).now);
  if (status.state === "expired")
    throw new Error(`This license key expired on ${verified.license.expires}.`);
  if (!confirmed) {
    const change = await previewLicense(clean, now);
    if (change.warnings.length)
      throw new Error(`Please confirm first: ${change.warnings.join(" ")}`);
  }
  const file = filePath();
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, `${clean}\n`, { encoding: "utf8", mode: 0o600 });
  await rename(temp, file);
  cached = null;
  return status;
}

/** The saved key text, or null. */
export async function readLicenseKey(): Promise<string | null> {
  try {
    return (await readFile(filePath(), "utf8")).trim() || null;
  } catch {
    return null;
  }
}

/** Removes the license. Free limits apply again; nothing saved is deleted. */
export async function removeLicense(): Promise<void> {
  await rm(filePath(), { force: true });
  cached = null;
}
