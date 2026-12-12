/**
 * Official builds: the list of every file in a build with its fingerprint (SHA-256), signed with
 * the owner's release key. PortBee checks its own files (.output) against that list when it starts:
 * an untouched release is "official"; a copy where any file was changed, added or removed is
 * "unofficial" and accepts no license keys.
 *
 * A release file (portbee-1.2.0.tar.gz) carries a second signed list, release.json, over everything
 * in it (.output, scripts, package.json, CHANGELOG.md), which the updater checks before it installs
 * anything.
 *
 * Used by scripts/release/sign-build.mjs (signing, owner only) and by PortBee itself (checking).
 */
import { createHash, createPublicKey, sign, verify, createPrivateKey } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

/** The signed list sits next to the files it lists, and is the only file not in it. */
export const MANIFEST_FILE = "official.json";
/** The signed list over a whole release bundle. */
export const RELEASE_FILE = "release.json";

/**
 * Every file under `root`, as [path relative to root with "/", SHA-256 hex], sorted.
 * @param {string} root
 * @returns {[string, string][]}
 */
export function fingerprints(root, skip = MANIFEST_FILE) {
  /** @type {[string, string][]} */
  const out = [];
  /** @param {string} dir */
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      const relative = path.relative(root, full).split(path.sep).join("/");
      if (relative === skip) continue;
      if (statSync(full).isDirectory()) walk(full);
      else out.push([relative, createHash("sha256").update(readFileSync(full)).digest("hex")]);
    }
  };
  walk(root);
  return out.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * @typedef {{ v: 1; version: string; signedAt: string; released?: string; line?: "all" | "licensed"; files: Record<string, string> }} Manifest
 * @typedef {{ manifest: string; signature: string }} SignedManifest
 */

/**
 * Signs the build in `root`: writes nothing, returns the signed list. `extra.released` is the
 * release date (YYYY-MM-DD, which license keys are compared with); `extra.line` whether the release
 * is for everyone or for licensed customers only (a fix for an older line).
 * @param {string} root @param {string} privateKeyPem @param {string} version
 * @param {{ released?: string; line?: "all" | "licensed"; file?: string }} [extra]
 * @returns {SignedManifest}
 */
export function signBuild(root, privateKeyPem, version, extra = {}) {
  const { file = MANIFEST_FILE, ...fields } = extra;
  /** @type {Manifest} */
  const manifest = {
    v: 1,
    version,
    signedAt: new Date().toISOString(),
    ...fields,
    files: Object.fromEntries(fingerprints(root, file)),
  };
  const text = Buffer.from(JSON.stringify(manifest)).toString("base64url");
  const signature = sign(null, Buffer.from(text), createPrivateKey(privateKeyPem)).toString(
    "base64url",
  );
  return { manifest: text, signature };
}

/**
 * @typedef {{ state: "official"; version: string; signedAt: string; released: string; line: "all" | "licensed"; files: number }
 *   | { state: "unofficial"; reason: string; changed: string[] }} BuildCheck
 */

/**
 * Checks the build in `root` against its signed list (`file`: official.json, or release.json for a
 * whole release bundle).
 * @param {string} root @param {string} publicKeyPem @param {string} [listFile]
 * @returns {BuildCheck}
 */
export function checkBuild(root, publicKeyPem, listFile = MANIFEST_FILE) {
  const file = path.join(root, listFile);
  if (!existsSync(file))
    return {
      state: "unofficial",
      reason: "This build isn't signed (it wasn't made by the release script).",
      changed: [],
    };
  /** @type {SignedManifest} */
  let signed;
  /** @type {Manifest} */
  let manifest;
  try {
    signed = JSON.parse(readFileSync(file, "utf8"));
    manifest = JSON.parse(Buffer.from(signed.manifest, "base64url").toString("utf8"));
  } catch {
    return {
      state: "unofficial",
      reason: "The build's signed file list can't be read.",
      changed: [],
    };
  }
  /** @returns {boolean} */
  const signedByOwner = () => {
    try {
      return (
        Boolean(publicKeyPem.trim()) &&
        verify(
          null,
          Buffer.from(signed.manifest),
          createPublicKey(publicKeyPem),
          Buffer.from(signed.signature, "base64url"),
        )
      );
    } catch {
      return false;
    }
  };
  const valid = signedByOwner();
  if (!valid)
    return {
      state: "unofficial",
      reason: "The build's file list isn't signed with the PortBee release key.",
      changed: [],
    };
  const actual = new Map(fingerprints(root, listFile));
  /** @type {string[]} */
  const changed = [];
  for (const [name, hash] of Object.entries(manifest.files)) {
    const now = actual.get(name);
    if (now === undefined) changed.push(`${name} (missing)`);
    else if (now !== hash) changed.push(`${name} (changed)`);
  }
  for (const name of actual.keys()) if (!(name in manifest.files)) changed.push(`${name} (added)`);
  if (changed.length) {
    return {
      state: "unofficial",
      reason: `${changed.length} ${changed.length === 1 ? "file differs" : "files differ"} from the signed release.`,
      changed,
    };
  }
  return {
    state: "official",
    version: manifest.version,
    signedAt: manifest.signedAt,
    // Builds signed before release dates were recorded: the day they were signed.
    released: manifest.released ?? manifest.signedAt.slice(0, 10),
    line: manifest.line ?? "all",
    files: actual.size,
  };
}
