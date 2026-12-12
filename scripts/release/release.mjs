#!/usr/bin/env node
/**
 * Makes an official PortBee release, for the owner only:
 *
 *   npm run release -- keys        once, ever: make the release key pair in ~/portbee-release
 *   npm run release                check, build, sign, pack, and publish the version in package.json
 *   npm run release -- --no-publish   the same, but only make the files (in releases/)
 *
 * Before releasing: raise "version" in package.json, write its section in CHANGELOG.md, commit.
 * Then it:
 *   1. checks the work is committed, the version is new and has a CHANGELOG section, and the tests,
 *      types and lint pass (--skip-checks to skip those three);
 *   2. builds, and signs the build with the release key (the date of release goes in);
 *   3. packs releases/portbee-<version>.tar.gz (.output, scripts, package.json, CHANGELOG.md, with a
 *      signed list over all of it, which the updater checks before installing), its SHA-256, and
 *      releases.json (every release, newest first, for Settings → Updates);
 *   4. tags v<version> and publishes the three files as a GitHub release in RELEASES_REPO
 *      (src/lib/edition.ts), with the CHANGELOG section as its notes.
 *
 * Options: --keys <folder> (where the release key is), --line licensed (a fix only paying customers
 * get; or write "· for licensed customers" in its CHANGELOG heading).
 */
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { compareVersions, readChangelog } from "./changelog.mjs";
import { RELEASE_FILE } from "./manifest.mjs";
import { projectRoot, signFolder, signingKeyDir } from "./sign-build.mjs";

const args = process.argv.slice(2);
const flag = (/** @type {string} */ name) => args.includes(`--${name}`);
const option = (/** @type {string} */ name) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
};
const run = (/** @type {string} */ cmd, /** @type {string[]} */ list, quiet = false) =>
  execFileSync(cmd, list, {
    cwd: projectRoot,
    encoding: "utf8",
    stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit",
  });
const step = (/** @type {string} */ text) => console.log(`\n  ${text}`);

function releasesRepo() {
  const text = readFileSync(path.join(projectRoot, "src", "lib", "edition.ts"), "utf8");
  const repo = text.match(/RELEASES_REPO = "([^"]+)"/)?.[1];
  if (!repo) throw new Error("RELEASES_REPO is not set in src/lib/edition.ts.");
  return repo;
}

/** Every file under `root`, as paths relative to it. */
function filesIn(root, dir = "") {
  /** @type {string[]} */
  const out = [];
  for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesIn(root, rel));
    else out.push(rel);
  }
  return out;
}

/**
 * The release goes to a public repo, so refuse to pack anything private: key, certificate-store
 * and environment files, a data folder, a real PEM private key, or the text of the release or
 * license signing keys on this computer.
 */
function checkNothingSecret(root, keyDir) {
  const secrets = [
    path.join(keyDir, "private.pem"),
    path.join(os.homedir(), "portbee-license", "private.pem"),
    path.join(os.homedir(), "portcurse-license", "private.pem"),
  ]
    .filter((file) => existsSync(file))
    .map((file) => readFileSync(file, "utf8").replace(/-----[^-]+-----|\s/g, ""))
    .filter((body) => body.length > 20);
  const pem = /-----BEGIN [A-Z ]*PRIVATE KEY-----\s*[A-Za-z0-9+/=]{40,}/;
  /** @type {string[]} */
  const found = [];
  for (const file of filesIn(root)) {
    const name = file.split(path.sep).join("/");
    if (
      /(^|\/)(data|\.env[^/]*|portbee-release|portbee-license|portcurse-license)(\/|$)/.test(
        name,
      ) ||
      /\.(pem|key|p12|pfx|env)$/i.test(name)
    ) {
      found.push(`${name} (a private kind of file)`);
      continue;
    }
    const text = readFileSync(path.join(root, file)).toString("latin1");
    if (pem.test(text)) found.push(`${name} (holds a private key)`);
    else if (secrets.some((body) => text.replace(/\s/g, "").includes(body)))
      found.push(`${name} (holds a signing key from this computer)`);
  }
  if (found.length)
    throw new Error(
      `Not released: the release file would contain private things, and it goes to a public repo:\n    ${found.join("\n    ")}`,
    );
}

function makeKeys() {
  const dir = path.resolve(option("keys") ?? path.join(os.homedir(), "portbee-release"));
  const keyFile = path.join(projectRoot, "src", "lib", "license", "release-key.ts");
  let publicPem;
  if (existsSync(path.join(dir, "private.pem"))) {
    // Never replace: a new pair would make every release signed so far look unofficial.
    console.log(`\n  A release key pair already exists in ${dir}. Nothing was changed.`);
    publicPem = readFileSync(path.join(dir, "public.pem"), "utf8");
  } else {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(
      path.join(dir, "private.pem"),
      privateKey.export({ type: "pkcs8", format: "pem" }),
      { mode: 0o600 },
    );
    publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    writeFileSync(path.join(dir, "public.pem"), publicPem);
    console.log(`
  Release key pair created in ${dir}
    private.pem  SECRET. It signs PortBee releases. Back it up with your license keys (encrypted USB +
                 password manager), but keep the two folders apart. Never put it on a server.
    public.pem   Safe to share.`);
  }
  const text = readFileSync(keyFile, "utf8").replace(
    /RELEASE_PUBLIC_KEY = `[^`]*`/,
    `RELEASE_PUBLIC_KEY = \`${publicPem.trim()}\``,
  );
  writeFileSync(keyFile, text);
  console.log(
    `  Public key written to src/lib/license/release-key.ts. Commit it; releases from now on are signed with this pair.\n`,
  );
}

function release() {
  const pkg = JSON.parse(readFileSync(path.join(projectRoot, "package.json"), "utf8"));
  const version = String(pkg.version ?? "");
  if (!/^\d+\.\d+\.\d+$/.test(version))
    throw new Error(`package.json's version must look like 1.2.0 (it is "${version}").`);
  const changelog = readChangelog(readFileSync(path.join(projectRoot, "CHANGELOG.md"), "utf8"));
  const entry = changelog.find((item) => item.version === version);
  if (!entry || !entry.notes)
    throw new Error(
      `CHANGELOG.md has no notes for ${version}. Add a "## ${version}" section first.`,
    );
  const line = option("line") === "licensed" ? "licensed" : entry.line;
  const publish = !flag("no-publish");

  step(`PortBee ${version}${line === "licensed" ? " (for licensed customers)" : ""}`);
  if (publish) {
    if (run("git", ["status", "--porcelain"], true).trim())
      throw new Error(
        "There are uncommitted changes. Commit them first, so the release matches the code.",
      );
    if (run("git", ["tag", "--list", `v${version}`], true).trim())
      throw new Error(`v${version} is already released. Raise the version in package.json.`);
  }
  const keyDir = signingKeyDir(option("keys"));
  if (!existsSync(path.join(keyDir, "private.pem")))
    throw new Error(`No release key in ${keyDir}. Run: npm run release -- keys`);

  if (!flag("skip-checks")) {
    step("Checking: tests, types, lint…");
    run("npm", ["test"]);
    run("npx", ["tsc", "--noEmit"]);
    run("npm", ["run", "lint"]);
  }
  step("Building…");
  run("npm", ["run", "build"]);

  const released = new Date().toISOString().slice(0, 10);
  step("Signing the build…");
  signFolder(path.join(projectRoot, ".output"), keyDir, version, { released, line });

  step("Packing…");
  const out = path.join(projectRoot, "releases");
  const bundle = path.join(out, `bundle-${version}`);
  rmSync(bundle, { recursive: true, force: true });
  mkdirSync(bundle, { recursive: true });
  for (const name of [".output", "scripts", "package.json", "CHANGELOG.md"])
    cpSync(path.join(projectRoot, name), path.join(bundle, name), { recursive: true });
  // Only what a server needs: not the license tool, the release scripts, or the test stand-ins.
  for (const name of [
    "license",
    "release",
    "build-oui.mjs",
    "fake-directory.mjs",
    "fake-idp.mjs",
    "fake-sftp.mjs",
    "fake-switch.mjs",
  ]) {
    rmSync(path.join(bundle, "scripts", name), { recursive: true, force: true });
  }
  for (const file of filesIn(bundle))
    if (/\.test\.(mjs|js|ts)$/.test(file)) rmSync(path.join(bundle, file));
  checkNothingSecret(bundle, keyDir);
  signFolder(bundle, keyDir, version, { released, line, file: RELEASE_FILE });
  const file = `portbee-${version}.tar.gz`;
  const tarball = path.join(out, file);
  execFileSync("tar", ["czf", tarball, "-C", bundle, "."]);
  rmSync(bundle, { recursive: true, force: true });
  const sha256 = createHash("sha256").update(readFileSync(tarball)).digest("hex");
  writeFileSync(`${tarball}.sha256`, `${sha256}  ${file}\n`);

  // Every release, newest first, for Settings → Updates. Dates of earlier ones from their tags.
  const repo = releasesRepo();
  const dateOf = (/** @type {string} */ v) => {
    if (v === version) return released;
    try {
      return run("git", ["log", "-1", "--format=%cs", `v${v}`], true).trim() || null;
    } catch {
      return null;
    }
  };
  const releases = changelog
    .map((item) => ({
      version: item.version,
      released: dateOf(item.version),
      line: item.version === version ? line : item.line,
      notes: item.notes,
      file: `portbee-${item.version}.tar.gz`,
      url: `https://github.com/${repo}/releases/download/v${item.version}/portbee-${item.version}.tar.gz`,
      sha256: item.version === version ? sha256 : null,
    }))
    .filter((item) => item.released)
    .sort((a, b) => compareVersions(b.version, a.version));
  writeFileSync(
    path.join(out, "releases.json"),
    `${JSON.stringify({ latest: releases[0]?.version ?? version, releases }, null, 2)}\n`,
  );
  console.log(
    `  ${path.relative(projectRoot, tarball)} (${(readFileSync(tarball).length / 1048576).toFixed(1)} MB), .sha256, releases.json`,
  );

  if (!publish) {
    step(
      "Not published (--no-publish). Upload the .tar.gz on a server's Settings → Updates page to install it.\n",
    );
    return;
  }
  step(`Publishing to ${repo}…`);
  writeFileSync(path.join(out, "notes.md"), `${entry.notes}\n`);
  run("git", ["tag", "-a", `v${version}`, "-m", `PortBee ${version}`]);
  run("git", ["push", "origin", `v${version}`]);
  run("gh", [
    "release",
    "create",
    `v${version}`,
    "--repo",
    repo,
    "--title",
    `PortBee ${version}`,
    "--notes-file",
    path.join(out, "notes.md"),
    tarball,
    `${tarball}.sha256`,
    path.join(out, "releases.json"),
  ]);
  step(`Released ${version}. Servers see it under Settings → Updates → Check for updates.\n`);
}

try {
  if (args[0] === "keys") makeKeys();
  else release();
} catch (err) {
  console.error(`\n  ${err instanceof Error ? err.message : err}\n`);
  process.exit(1);
}
