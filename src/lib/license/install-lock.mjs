/**
 * How a license key is locked to one installation without saying which one.
 *
 * A key is signed, not encrypted: anyone can decode it and read what is in it. So instead of the
 * installation ID (PBI-…), a locked key carries a "lock": a random salt and a slow one-way
 * fingerprint (scrypt) of the ID. PortBee checks its own ID against it; nobody can work the ID
 * back out of the key, and trying every possible ID (32^12 of them) at this cost is out of reach.
 *
 * Shared by PortBee (src/lib/license/install.server.ts) and the owner's license tool
 * (scripts/license/license.mjs), so both always compute it the same way.
 */
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

// About 50-100 ms and 32 MB per check: nothing for one check, far too much for trying IDs.
const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const LOCK_FORMAT = /^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/;

/** The ID without its prefix: PBI-7K3Q-M9XA-2FTD and PCI-7K3Q-M9XA-2FTD are the same installation. */
const bodyOf = (/** @type {string} */ id) =>
  id
    .trim()
    .toUpperCase()
    .replace(/^(PBI|PCI)-/, "");

/** @param {string} text @param {string} salt */
function fingerprint(text, salt) {
  return scryptSync(`portbee-install:${text}`, salt, 32, COST);
}

/** A new lock for an installation ID. @param {string} installId */
export function makeLock(installId) {
  const salt = randomBytes(16).toString("base64url");
  return `${salt}.${fingerprint(bodyOf(installId), salt).toString("base64url")}`;
}

/** Whether a lock was made for this installation ID. @param {string} lock @param {string} installId */
export function lockMatches(lock, installId) {
  if (!LOCK_FORMAT.test(lock)) return false;
  const [salt, hash] = lock.split(".");
  const expected = Buffer.from(hash, "base64url");
  const same = (/** @type {Buffer} */ actual) =>
    expected.length === actual.length && timingSafeEqual(expected, actual);
  // Locks made before the rename were taken over the whole "PCI-…" ID.
  return (
    same(fingerprint(bodyOf(installId), salt)) ||
    same(fingerprint(`PCI-${bodyOf(installId)}`, salt))
  );
}
