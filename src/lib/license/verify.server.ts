import { createPublicKey, verify } from "node:crypto";
import { WARN_DAYS, type LicensePayload, type LicenseStatus } from "./types.ts";
import { LOCK_FORMAT } from "./install-lock.mjs";

/**
 * A license key is three parts joined by dots:  PB1.<details>.<signature>
 * (keys made before the rename start with PCS1. and keep working).
 * The details are JSON in base64url. The signature is Ed25519 over the details part,
 * made with the owner's private key. Change one character of the details and the check fails.
 */
/** PB1: PortBee keys. PCS1: the same keys from before the rename (Portcurse), still accepted. */
const PREFIXES = ["PB1", "PCS1"];
const DAY = 86_400_000;

export type Verified = { ok: true; license: LicensePayload } | { ok: false; error: string };

export function verifyLicenseKey(key: string, publicKeyPem: string): Verified {
  if (!publicKeyPem.trim()) {
    return {
      ok: false,
      error: "This copy of PortBee has no license public key, so it cannot accept license keys.",
    };
  }
  const parts = key.replace(/\s+/g, "").split(".");
  if (parts.length !== 3 || !PREFIXES.includes(parts[0]))
    return { ok: false, error: "That is not a PortBee license key." };
  const [prefix, body, signature] = parts;

  let valid: boolean;
  try {
    const publicKey = createPublicKey(publicKeyPem);
    // The prefix is part of what was signed, so it can't be swapped.
    valid = verify(
      null,
      Buffer.from(`${prefix}.${body}`),
      publicKey,
      Buffer.from(signature, "base64url"),
    );
  } catch {
    valid = false;
  }
  if (!valid)
    return { ok: false, error: "This license key is not valid. Check that it was copied in full." };

  let license: LicensePayload;
  try {
    license = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as LicensePayload;
  } catch {
    return { ok: false, error: "This license key could not be read." };
  }
  const problem = shapeProblem(license);
  return problem ? { ok: false, error: problem } : { ok: true, license };
}

/** Where a verified license stands on a given day. */
export function licenseState(license: LicensePayload, now: Date): LicenseStatus {
  const endOfLastDay = Date.parse(`${license.expires}T23:59:59.999Z`);
  const daysLeft = Math.floor((endOfLastDay - now.getTime()) / DAY);
  const state =
    now.getTime() > endOfLastDay ? "expired" : daysLeft <= WARN_DAYS ? "expiring" : "active";
  return { state, license, daysLeft };
}

function shapeProblem(value: LicensePayload): string | null {
  const limit = (n: unknown) =>
    n === null || (typeof n === "number" && Number.isInteger(n) && n >= 0);
  const date = (s: unknown) =>
    typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
  const ok =
    value?.v === 1 &&
    typeof value.id === "string" &&
    typeof value.customer === "string" &&
    typeof value.plan === "string" &&
    limit(value.switches) &&
    limit(value.subnets) &&
    (value.renewals === undefined || limit(value.renewals)) &&
    (value.buttons === undefined || limit(value.buttons)) &&
    (value.buttonDevices === undefined || limit(value.buttonDevices)) &&
    (value.backupJobs === undefined || limit(value.backupJobs)) &&
    Array.isArray(value.features) &&
    value.features.every((item) => typeof item === "string") &&
    date(value.issued) &&
    date(value.expires) &&
    (value.install === undefined ||
      (typeof value.install === "string" && /^(PBI|PCI)-[0-9A-Z-]{14}$/.test(value.install))) &&
    (value.lock === undefined ||
      (typeof value.lock === "string" && LOCK_FORMAT.test(value.lock))) &&
    // A developer key is only valid locked to one installation.
    (value.dev === undefined || (value.dev === true && typeof value.lock === "string"));
  return ok
    ? null
    : "This license key is from a newer version of PortBee. Update PortBee and try again.";
}
