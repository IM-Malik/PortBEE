import path from "node:path";
import { checkBuild } from "../../../scripts/release/manifest.mjs";
import { LICENSE_PUBLIC_KEY } from "./public-key.ts";
import { RELEASE_PUBLIC_KEY } from "./release-key.ts";

/** Builds are checked with the release key; with the license key while no release pair is made. */
export const BUILD_PUBLIC_KEY = RELEASE_PUBLIC_KEY.trim() ? RELEASE_PUBLIC_KEY : LICENSE_PUBLIC_KEY;

/**
 * Is this copy of PortBee an official release? Checked once when it starts: the files of the
 * build are compared with the list the owner signed at release (scripts/release/sign-build.mjs).
 *
 *   official     every file is as released: everything works.
 *   unofficial   a file was changed, added or removed (or the build was never signed): PortBee
 *                still runs, says so in Settings → License and in the sidebar, and accepts no
 *                license keys, so the Community limits apply.
 *   development  run from the source with `npm run dev` or the tests: not a release, keys work.
 */
export type BuildStatus =
  | {
      state: "official";
      version: string;
      signedAt: string;
      released: string;
      line: "all" | "licensed";
    }
  | { state: "unofficial"; reason: string; changed: string[] }
  | { state: "development" };

let checked: BuildStatus | null = null;
let publicKey = BUILD_PUBLIC_KEY;

/** Where the running build is: the production server is started from the PortBee folder. */
const buildRoot = () => process.env.PORTBEE_BUILD_DIR ?? path.resolve(".output");

export function buildStatus(): BuildStatus {
  if (checked) return checked;
  if (process.env.NODE_ENV !== "production" || process.env.NODE_TEST_CONTEXT) {
    checked = { state: "development" };
    return checked;
  }
  const result = checkBuild(buildRoot(), publicKey);
  checked =
    result.state === "official"
      ? {
          state: "official",
          version: result.version,
          signedAt: result.signedAt,
          released: result.released,
          line: result.line,
        }
      : result;
  if (checked.state === "unofficial") {
    console.warn(
      `[portbee] Unofficial build: ${checked.reason} License keys are not accepted; the Community limits apply.`,
    );
    for (const line of checked.changed.slice(0, 10)) console.warn(`  ${line}`);
  }
  return checked;
}

/** Why a key can't be used on this copy, or null when it can. */
export function keysRefused(): string | null {
  const build = buildStatus();
  return build.state === "unofficial"
    ? "This copy of PortBee is an unofficial build (modified, or not a signed release), so it can't use license keys. Install an official release to use your license."
    : null;
}

/** For tests: check a given folder as if it were the running build. */
export function setBuildForTests(next: { root: string; publicKey: string } | null) {
  checked = null;
  if (next) {
    process.env.PORTBEE_BUILD_DIR = next.root;
    publicKey = next.publicKey;
    const result = checkBuild(next.root, next.publicKey);
    checked =
      result.state === "official"
        ? {
            state: "official",
            version: result.version,
            signedAt: result.signedAt,
            released: result.released,
            line: result.line,
          }
        : result;
  } else {
    delete process.env.PORTBEE_BUILD_DIR;
    publicKey = BUILD_PUBLIC_KEY;
  }
}

/**
 * The maintenance window: a paid key covers the PortBee versions released before its end date.
 * On an official release that came out after the key ended: why the key doesn't count here (the
 * Community limits apply), or null. Developer keys and builds from the source are not affected.
 */
export function outsideWindow(license: { expires: string; dev?: boolean }): string | null {
  const build = buildStatus();
  if (license.dev || build.state !== "official" || build.released <= license.expires) return null;
  return `Your license covers PortBee versions released until ${license.expires}. This version (${build.version}) came out on ${build.released}, so the Community limits apply. Renew the license to use it, or go back to the earlier version in Settings → Updates.`;
}

/** The key builds and update files are checked with (tests may swap it, see setBuildForTests). */
export function buildPublicKey(): string {
  return publicKey;
}

/** For tests: check update files with this key. */
export function setBuildKeyForTests(pem: string | null) {
  publicKey = pem ?? BUILD_PUBLIC_KEY;
}
