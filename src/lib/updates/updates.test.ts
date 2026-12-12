import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const { signBuild, MANIFEST_FILE, RELEASE_FILE } =
  (await import("../../../scripts/release/manifest.mjs")) as typeof import("../../../scripts/release/manifest.mjs");
const { readChangelog, compareVersions } =
  (await import("../../../scripts/release/changelog.mjs")) as typeof import("../../../scripts/release/changelog.mjs");
const { offersFor, covers, readReleases } = await import("./offers.ts");
const { setBuildKeyForTests } = await import("../license/official.server.ts");
const updater = await import("./updater.server.ts");

const owner = generateKeyPairSync("ed25519");
const privatePem = owner.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const publicPem = owner.publicKey.export({ type: "spki", format: "pem" }).toString();

/** A release file as npm run release makes it: a signed .output inside a signed bundle. */
async function releaseFile(
  version: string,
  options: { released?: string; key?: string; tamper?: boolean; link?: boolean } = {},
) {
  const bundle = await mkdtemp(path.join(tmpdir(), "bundle-"));
  mkdirSync(path.join(bundle, ".output", "server"), { recursive: true });
  writeFileSync(
    path.join(bundle, ".output", "server", "index.mjs"),
    `export const version = "${version}";\n`,
  );
  mkdirSync(path.join(bundle, "scripts"));
  writeFileSync(path.join(bundle, "scripts", "start.mjs"), `// ${version}\n`);
  writeFileSync(path.join(bundle, "package.json"), JSON.stringify({ name: "portbee", version }));
  writeFileSync(path.join(bundle, "CHANGELOG.md"), `## ${version}\n\nNotes for ${version}.\n`);
  if (options.link) symlinkSync("/etc/passwd", path.join(bundle, "scripts", "evil"));
  const key = options.key ?? privatePem;
  const released = options.released ?? "2026-12-01";
  writeFileSync(
    path.join(bundle, ".output", MANIFEST_FILE),
    JSON.stringify(signBuild(path.join(bundle, ".output"), key, version, { released })),
  );
  writeFileSync(
    path.join(bundle, RELEASE_FILE),
    JSON.stringify(signBuild(bundle, key, version, { released, file: RELEASE_FILE })),
  );
  if (options.tamper)
    writeFileSync(path.join(bundle, "scripts", "start.mjs"), "// changed after signing\n");
  const file = path.join(await mkdtemp(path.join(tmpdir(), "rel-")), `portbee-${version}.tar.gz`);
  execFileSync("tar", ["czf", file, "-C", bundle, "."]);
  return file;
}

/** An installed PortBee (no source folder) at `version`, with some data. */
async function installed(version: string) {
  const app = await mkdtemp(path.join(tmpdir(), "app-"));
  mkdirSync(path.join(app, ".output", "server"), { recursive: true });
  writeFileSync(
    path.join(app, ".output", "server", "index.mjs"),
    `export const version = "${version}";\n`,
  );
  mkdirSync(path.join(app, "scripts"));
  writeFileSync(path.join(app, "scripts", "start.mjs"), `// ${version}\n`);
  writeFileSync(path.join(app, "package.json"), JSON.stringify({ name: "portbee", version }));
  mkdirSync(path.join(app, "data"));
  writeFileSync(path.join(app, "data", "devices.json"), `{"before":true}`);
  process.env.PORTBEE_APP_DIR = app;
  return app;
}

test("CHANGELOG: versions, notes, and the 'for licensed customers' mark; versions compare as numbers", () => {
  const entries = readChangelog(
    "# What's new\n\nintro\n\n## 1.3.4 · for licensed customers\n\nFix A.\n\n## 1.10.0\n\nBig.\n",
  );
  assert.deepEqual(
    entries.map((entry) => [entry.version, entry.line, entry.notes]),
    [
      ["1.3.4", "licensed", "Fix A."],
      ["1.10.0", "all", "Big."],
    ],
  );
  assert.ok(compareVersions("1.10.0", "1.9.9") > 0);
  assert.equal(compareVersions("1.2.0", "1.2.0"), 0);
});

test("offers: the newest for everyone; a fix for the line running now only with a license; the maintenance window", () => {
  const release = (version: string, released: string, line: "all" | "licensed" = "all") => ({
    version,
    released,
    line,
    notes: "",
    file: "",
    url: "https://x/y.tar.gz",
    sha256: null,
  });
  const releases = [
    release("1.5.0", "2027-06-01"),
    release("1.3.4", "2027-05-01", "licensed"),
    release("1.3.3", "2027-01-01", "licensed"),
    release("1.4.0", "2027-03-01"),
  ];
  // Community on 1.3.2: only the newest.
  assert.deepEqual(
    offersFor("1.3.2", releases, null).map((offer) => [offer.version, offer.kind, offer.covered]),
    [["1.5.0", "newest", true]],
  );
  // Licensed until 2027-04-30 on 1.3.2: the newest (not covered), and the newest fix for 1.3 (not covered either).
  assert.deepEqual(
    offersFor("1.3.2", releases, { expires: "2027-04-30" }).map((offer) => [
      offer.version,
      offer.kind,
      offer.covered,
    ]),
    [
      ["1.5.0", "newest", false],
      ["1.3.4", "line", false],
    ],
  );
  // Licensed until 2027-12-31: both covered.
  assert.ok(
    offersFor("1.3.2", releases, { expires: "2027-12-31" }).every((offer) => offer.covered),
  );
  // On the newest already: nothing.
  assert.deepEqual(offersFor("1.5.0", releases, { expires: "2027-12-31" }), []);
  assert.equal(covers("2027-05-01", "2027-05-01"), true, "released on the last day: covered");
  assert.equal(covers("2027-05-01", "2027-05-02"), false);
  assert.deepEqual(
    readReleases({
      releases: [{ version: "x" }, { version: "1.0.0", released: "2026-12-01", url: "https://a" }],
    }).map((item) => item.version),
    ["1.0.0"],
  );
});

test("updating: checked before anything changes; data copied; old version kept; going back, with the data", async () => {
  setBuildKeyForTests(publicPem);
  const app = await installed("1.0.0");
  const file = await releaseFile("1.1.0");

  const checked = await updater.checkUpdateFile(file);
  assert.equal(checked.version, "1.1.0");
  assert.equal(checked.released, "2026-12-01");
  assert.equal(
    readFileSync(path.join(app, "package.json"), "utf8").includes("1.0.0"),
    true,
    "nothing changed by checking",
  );

  // Config Backups are left where they are: not copied, and still there after going back (E-9).
  mkdirSync(path.join(app, "data", "backups", "config", "run1"), { recursive: true });
  writeFileSync(
    path.join(app, "data", "backups", "config", "run1", "core-1.txt"),
    "hostname core-1\n",
  );
  const entry = await updater.installChecked(checked, "owner");
  assert.equal(
    existsSync(path.join(app, entry.dataCopy!, "backups", "config")),
    false,
    "the config backups weren't copied",
  );
  assert.deepEqual([entry.from, entry.to], ["1.0.0", "1.1.0"]);
  assert.match(readFileSync(path.join(app, "scripts", "start.mjs"), "utf8"), /1\.1\.0/);
  assert.match(readFileSync(path.join(app, ".output", "server", "index.mjs"), "utf8"), /1\.1\.0/);
  assert.ok(existsSync(path.join(app, entry.dataCopy!, "devices.json")), "data copied first");
  assert.equal(updater.previousVersion()?.version, "1.0.0");

  // The new version changes the data; going back with the data puts the old data back.
  writeFileSync(path.join(app, "data", "devices.json"), `{"after":true}`);
  writeFileSync(
    path.join(app, "data", "backups", "config", "run1", "core-2.txt"),
    "made after the update\n",
  );
  const back = await updater.goBack("owner", true);
  assert.equal(
    readFileSync(path.join(app, "data", "backups", "config", "run1", "core-2.txt"), "utf8"),
    "made after the update\n",
    "config backups survive going back with data",
  );
  assert.deepEqual([back.from, back.to], ["1.1.0", "1.0.0"]);
  assert.match(readFileSync(path.join(app, "scripts", "start.mjs"), "utf8"), /1\.0\.0/);
  assert.equal(readFileSync(path.join(app, "data", "devices.json"), "utf8"), `{"before":true}`);
  assert.ok(
    existsSync(path.join(app, back.dataCopy!, "devices.json")),
    "the data changed since is set aside, not deleted",
  );
  assert.deepEqual(
    updater.updateHistory().map((item) => item.kind),
    ["back", "update"],
  );
});

test("refused: a changed file, another key, a link, a file that isn't an update, and a copy of the source", async () => {
  setBuildKeyForTests(publicPem);
  const app = await installed("1.0.0");
  const before = readFileSync(path.join(app, "scripts", "start.mjs"), "utf8");
  await assert.rejects(
    updater.checkUpdateFile(await releaseFile("1.1.0", { tamper: true })),
    /not an official PortBee release: 1 file differs/,
  );
  const other = generateKeyPairSync("ed25519")
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();
  await assert.rejects(
    updater.checkUpdateFile(await releaseFile("1.1.0", { key: other })),
    /isn't signed with the PortBee release key/,
  );
  await assert.rejects(
    updater.checkUpdateFile(await releaseFile("1.1.0", { link: true })),
    /contains a link/,
  );
  const junk = path.join(app, "junk.tar.gz");
  writeFileSync(junk, "not a tar file");
  await assert.rejects(updater.checkUpdateFile(junk), /isn't a PortBee update file/);
  assert.equal(
    readFileSync(path.join(app, "scripts", "start.mjs"), "utf8"),
    before,
    "nothing was installed",
  );
  assert.equal(
    existsSync(path.join(app, "updates", "staging")) &&
      execFileSync("ls", [path.join(app, "updates", "staging")])
        .toString()
        .trim(),
    "",
    "nothing left half-unpacked",
  );

  mkdirSync(path.join(app, "src"));
  await assert.rejects(
    updater.checkUpdateFile(await releaseFile("1.1.0")),
    /copy of the source code/,
  );
  rmSync(path.join(app, "src"), { recursive: true });
  await assert.rejects(updater.goBack("owner", false), /no earlier version/);
  setBuildKeyForTests(null);
});

test("update files are saved as they arrive, within the size limit and checksum", async () => {
  const app = await mkdtemp(path.join(tmpdir(), "portbee-incoming-"));
  const before = process.env.PORTBEE_APP_DIR;
  process.env.PORTBEE_APP_DIR = app;
  try {
    const { createHash } = await import("node:crypto");
    const body = Buffer.from("not really a release, just bytes");
    const sha = createHash("sha256").update(body).digest("hex");
    const saved = await updater.saveIncomingStream(new Blob([body]).stream(), sha);
    assert.deepEqual(readFileSync(saved), body);
    await assert.rejects(
      updater.saveIncomingStream(new Blob([body]).stream(), "0".repeat(64)),
      /checksum/,
    );
    assert.equal(existsSync(saved), false, "a file that doesn't match isn't left behind");
    assert.equal(existsSync(`${saved}.part`), false);
    await assert.rejects(updater.saveIncomingStream(new Blob([]).stream()), /empty/);
    // Too big: stops once past the limit, however the file is sent.
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 16 * 1024 * 1024;
        controller.enqueue(new Uint8Array(16 * 1024 * 1024));
      },
    });
    await assert.rejects(updater.saveIncomingStream(endless), /far bigger/);
    assert.ok(
      sent <= updater.MAX_UPDATE_BYTES + 32 * 1024 * 1024,
      "stopped reading soon after the limit",
    );
    assert.equal(existsSync(path.join(app, "updates", "incoming", "update.tar.gz.part")), false);
  } finally {
    if (before === undefined) delete process.env.PORTBEE_APP_DIR;
    else process.env.PORTBEE_APP_DIR = before;
    rmSync(app, { recursive: true, force: true });
  }
});

test("update uploads are only taken from PortBee's own pages", async () => {
  const { fromOwnPage } = await import("./origin.ts");
  const headers = (entries: Record<string, string>) => new Headers(entries);
  assert.equal(fromOwnPage(headers({ "sec-fetch-site": "same-origin" })), true);
  assert.equal(
    fromOwnPage(
      headers({ "sec-fetch-site": "same-site", origin: "https://pb:8443", host: "pb:8443" }),
    ),
    false,
    "another port on the same server",
  );
  assert.equal(fromOwnPage(headers({ "sec-fetch-site": "cross-site" })), false);
  assert.equal(
    fromOwnPage(headers({ origin: "https://pb:8443", host: "pb:8443" })),
    true,
    "older browsers: Origin matches Host",
  );
  assert.equal(fromOwnPage(headers({ origin: "https://evil.example", host: "pb:8443" })), false);
  assert.equal(fromOwnPage(headers({ origin: "null", host: "pb:8443" })), false);
  assert.equal(fromOwnPage(headers({ host: "pb:8443" })), false, "no Origin at all");
});
