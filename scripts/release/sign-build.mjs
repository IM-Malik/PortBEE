#!/usr/bin/env node
/**
 * Signs a build as an official PortBee release, with the owner's release key (made once with
 * `npm run release -- keys`, kept in ~/portbee-release; --keys <folder> for another place). Before a
 * release pair exists, the license key pair signs instead, as before.
 *
 *   npm run build
 *   npm run release:sign                  signs .output (writes .output/official.json)
 *
 * `npm run release` does this for you (and builds, packs and publishes). Change nothing in .output
 * after signing: one changed byte makes the copy unofficial.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MANIFEST_FILE, checkBuild, signBuild } from "./manifest.mjs";

export const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const home = (/** @type {string} */ p) =>
  p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p;

/** The public key built into this project for checking builds: the release key, or the license key while none. */
export function builtInBuildKey() {
  const read = (/** @type {string} */ file, /** @type {string} */ name) => {
    const text = readFileSync(path.join(projectRoot, "src", "lib", "license", file), "utf8");
    return text.match(new RegExp(`${name} = \`([^\`]*)\``))?.[1]?.trim() ?? "";
  };
  return (
    read("release-key.ts", "RELEASE_PUBLIC_KEY") || read("public-key.ts", "LICENSE_PUBLIC_KEY")
  );
}

/**
 * Where the private key that signs builds is: --keys, or ~/portbee-release; before a release pair
 * exists (nothing in release-key.ts), the license key folder.
 * @param {string | undefined} given
 */
export function signingKeyDir(given) {
  if (given) return path.resolve(home(given));
  const release = path.join(os.homedir(), "portbee-release");
  if (existsSync(path.join(release, "private.pem"))) return release;
  const releaseKeySet = Boolean(
    readFileSync(path.join(projectRoot, "src", "lib", "license", "release-key.ts"), "utf8").match(
      /RELEASE_PUBLIC_KEY = `\s*-----BEGIN/,
    ),
  );
  if (releaseKeySet)
    throw new Error(
      `No release key in ${release}. Copy your portbee-release folder there from your backup, or pass --keys <folder>.`,
    );
  const next = path.join(os.homedir(), "portbee-license");
  const old = path.join(os.homedir(), "portcurse-license");
  return !existsSync(next) && existsSync(old) ? old : next;
}

/**
 * Signs `root` (a build's .output, or a whole release bundle with `file: "release.json"`) and checks
 * it the way PortBee will. Returns the number of files.
 * @param {string} root @param {string} keyDir @param {string} version
 * @param {{ released?: string; line?: "all" | "licensed"; file?: string }} [extra]
 */
export function signFolder(root, keyDir, version, extra = {}) {
  const privatePath = path.join(keyDir, "private.pem");
  if (!existsSync(privatePath))
    throw new Error(`No private key in ${keyDir}. Pass --keys <folder> if it is somewhere else.`);
  const file = extra.file ?? MANIFEST_FILE;
  const signed = signBuild(root, readFileSync(privatePath, "utf8"), version, extra);
  writeFileSync(path.join(root, file), `${JSON.stringify(signed, null, 2)}\n`);
  const publicPem = readFileSync(path.join(keyDir, "public.pem"), "utf8");
  const check = checkBuild(root, publicPem, file);
  if (check.state !== "official") throw new Error(`Signed, but the check failed: ${check.reason}`);
  if (builtInBuildKey() !== publicPem.trim()) {
    console.warn(
      "  Warning: this key pair is not the one built into PortBee (src/lib/license/release-key.ts). Builds would show as unofficial.",
    );
  }
  return check.files;
}

// Run directly: sign .output.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--keys");
  try {
    const root = path.join(projectRoot, ".output");
    if (!existsSync(path.join(root, "server", "index.mjs")))
      throw new Error("No build yet. Run: npm run build");
    const version =
      JSON.parse(readFileSync(path.join(projectRoot, "package.json"), "utf8")).version ?? "0.0.0";
    const files = signFolder(root, signingKeyDir(at >= 0 ? args[at + 1] : undefined), version, {
      released: new Date().toISOString().slice(0, 10),
    });
    console.log(
      `\n  Official build ${version} signed: ${files} files.\n  Ship .output as it is now; any change makes it unofficial.\n`,
    );
  } catch (err) {
    console.error(`\n  ${err instanceof Error ? err.message : err}\n`);
    process.exit(1);
  }
}
