import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { cp, statfs } from "node:fs/promises";
import { checkBuild, MANIFEST_FILE, RELEASE_FILE } from "../../../scripts/release/manifest.mjs";
import { buildPublicKey } from "../license/official.server.ts";

/**
 * Updating PortBee from Settings → Updates, with no command line.
 *
 * An update file (portbee-1.2.0.tar.gz, uploaded or downloaded) is unpacked in updates/staging and
 * checked before anything changes: both signed lists (the whole release, and its .output) must check
 * out with the release key, and nothing in it may be a link. Then:
 *   1. data/ is copied to updates/data-before/<old version>-<time>/;
 *   2. the program files (.output, scripts, package.json, CHANGELOG.md) move to
 *      updates/previous/<old version>/ and the new ones take their place;
 *   3. PortBee restarts (the launcher, systemd or Docker brings it back up).
 * Going back swaps the previous version in again, and can put the data from before back too.
 *
 * Kept: the last 2 previous versions and the last 3 data copies.
 */

const run = promisify(execFile);
const PROGRAM = [".output", "scripts", "package.json", "CHANGELOG.md"];
const root = () => process.env.PORTBEE_APP_DIR ?? process.cwd();
const dir = (...parts: string[]) => path.join(root(), "updates", ...parts);

export type UpdateEntry = {
  at: string;
  by: string | null;
  from: string;
  to: string;
  dataCopy: string | null;
  kind: "update" | "back";
};
type State = { history: UpdateEntry[] };

function readState(): State {
  try {
    const parsed = JSON.parse(readFileSync(dir("state.json"), "utf8")) as State;
    return { history: Array.isArray(parsed.history) ? parsed.history : [] };
  } catch {
    return { history: [] };
  }
}
function writeState(state: State) {
  mkdirSync(dir(), { recursive: true });
  // A temporary file, then one rename: a crash mid-write leaves the old history whole (C-1).
  const temp = dir(`state.json.${process.pid}-${Date.now()}.tmp`);
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(temp, dir("state.json"));
}

/** The version running now (from package.json next to it), and whether this folder can be updated. */
/**
 * In the official Docker image (it sets PORTBEE_DOCKER=1): updating means running a newer image,
 * since a container can't replace its own image. `image` is its name, to show the commands.
 */
export function dockerImage(): string | null {
  if (process.env.PORTBEE_DOCKER !== "1") return null;
  return process.env.PORTBEE_IMAGE?.trim() || "portbee";
}

export function installation(): {
  version: string;
  updatable: boolean;
  reason: string | null;
  restartsItself: boolean;
  docker: string | null;
} {
  let version = "0.0.0";
  try {
    version = String(
      JSON.parse(readFileSync(path.join(root(), "package.json"), "utf8")).version ?? "0.0.0",
    );
  } catch {
    // No package.json: unknown version.
  }
  const source = existsSync(path.join(root(), "src")) || existsSync(path.join(root(), ".git"));
  const docker = dockerImage();
  return {
    version,
    updatable: !source && !docker,
    reason: docker
      ? "PortBee runs in Docker here, so it's updated by running the newer image: Check for updates shows the commands. Your data stays where it is."
      : source
        ? "This PortBee runs from a copy of the source code (a test or development server). Update it with git and npm run build; updates here are for installed releases."
        : null,
    docker,
    // Started by `npm start` (the launcher), systemd or Docker: it comes back up by itself.
    restartsItself: Boolean(
      process.env.PORTBEE_LAUNCHER || process.env.INVOCATION_ID || existsSync("/.dockerenv"),
    ),
  };
}

/** Throws if anything in the folder is a link (a release never has one). */
function refuseLinks(folder: string) {
  for (const name of readdirSync(folder)) {
    const full = path.join(folder, name);
    const info = lstatSync(full);
    if (info.isSymbolicLink())
      throw new Error(
        "This update file contains a link, which no PortBee release does. It was not installed.",
      );
    if (info.isDirectory()) refuseLinks(full);
  }
}

export type Checked = {
  version: string;
  released: string;
  line: "all" | "licensed";
  staging: string;
};

/** Unpacks an update file and checks it; changes nothing else. */
/** Most an update may unpack to: a release is far smaller. */
export const MAX_UNPACKED_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_ENTRIES = 200_000;

/**
 * What an update file would unpack to, read from its list of contents before anything is written
 * (audit S-22): a small file that unpacks to something huge is refused, and so is one there's no
 * room for. Stops reading as soon as it's too big.
 */
async function unpackedSize(file: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn("tar", ["tzvf", file], { windowsHide: true });
    let total = 0;
    let entries = 0;
    let rest = "";
    let refused: Error | null = null;
    const stop = (err: Error) => {
      refused ??= err;
      child.kill();
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop() ?? "";
      if (rest.length > 65_536) rest = "";
      for (const line of lines) {
        // -rw-r--r-- user/group  1234 2026-01-01 00:00 path
        const size = Number(line.trim().split(/\s+/)[2]);
        if (Number.isFinite(size)) total += size;
        entries++;
      }
      if (total > MAX_UNPACKED_BYTES || entries > MAX_ENTRIES)
        stop(
          new Error(
            "This update file unpacks to far more than a PortBee release. It was not installed.",
          ),
        );
    });
    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      if (refused) reject(refused);
      else if (code !== 0)
        reject(
          new Error(
            "This isn't a PortBee update file (it could not be unpacked). Download it again; it may be incomplete.",
          ),
        );
      else resolve(total);
    });
  });
}

export async function checkUpdateFile(file: string): Promise<Checked> {
  const here = installation();
  if (!here.updatable) throw new Error(here.reason!);
  const size = await unpackedSize(file);
  mkdirSync(dir(), { recursive: true });
  const disk = await statfs(dir());
  const free = disk.bavail * disk.bsize;
  // Room to unpack it, and to spare (the old version is kept too).
  if (free < size * 2 + 100 * 1024 * 1024) {
    const mb = (bytes: number) => `${Math.ceil(bytes / 1024 / 1024)} MB`;
    throw new Error(
      `Not enough free disk space to install this update: it needs about ${mb(size * 2 + 100 * 1024 * 1024)} and ${mb(free)} is free. It was not installed.`,
    );
  }
  const staging = dir("staging", `${Date.now()}`);
  rmSync(dir("staging"), { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  try {
    await run("tar", ["xzf", file, "-C", staging, "--no-same-owner", "--no-same-permissions"], {
      timeout: 120_000,
    });
  } catch {
    rmSync(staging, { recursive: true, force: true });
    throw new Error(
      "This isn't a PortBee update file (it could not be unpacked). Download it again; it may be incomplete.",
    );
  }
  try {
    refuseLinks(staging);
    const whole = checkBuild(staging, buildPublicKey(), RELEASE_FILE);
    if (whole.state !== "official")
      throw new Error(
        `This is not an official PortBee release: ${whole.reason} It was not installed.`,
      );
    const build = checkBuild(path.join(staging, ".output"), buildPublicKey(), MANIFEST_FILE);
    if (build.state !== "official" || build.version !== whole.version)
      throw new Error(
        "This release's build doesn't match its own signed list. It was not installed.",
      );
    for (const name of PROGRAM.filter((item) => item !== "CHANGELOG.md")) {
      if (!existsSync(path.join(staging, name)))
        throw new Error(`This update file has no ${name}. It was not installed.`);
    }
    return { version: whole.version, released: whole.released, line: whole.line, staging };
  } catch (err) {
    rmSync(staging, { recursive: true, force: true });
    throw err;
  }
}

/** Keeps the newest `keep` folders in `parent` (by name order, which starts with a time). */
function prune(parent: string, keep: number) {
  if (!existsSync(parent)) return;
  const names = readdirSync(parent).sort();
  for (const name of names.slice(0, Math.max(0, names.length - keep)))
    rmSync(path.join(parent, name), { recursive: true, force: true });
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

/**
 * Config Backups: never changed by an update, and often most of data/ (gigabytes). They stay where
 * they are and aren't copied (audit E-9).
 */
const CONFIG_BACKUPS = path.join("backups", "config");

/**
 * Copies data/ aside (before an update or going back), without the config backups, and without
 * holding up the server while it copies (audit E-9).
 */
async function copyData(label: string): Promise<string | null> {
  const data = path.join(root(), "data");
  if (!existsSync(data)) return null;
  const target = dir("data-before", `${stamp()}_${label}`);
  mkdirSync(path.dirname(target), { recursive: true });
  const skip = path.join(data, CONFIG_BACKUPS);
  await cp(data, target, {
    recursive: true,
    preserveTimestamps: true,
    filter: (source) => source !== skip && !source.startsWith(`${skip}${path.sep}`),
  });
  prune(dir("data-before"), 3);
  return path.relative(root(), target);
}

/** Moves the program files from one folder to another (same disk, so each move is instant). */
function moveProgram(from: string, to: string) {
  mkdirSync(to, { recursive: true });
  for (const name of PROGRAM) {
    const source = path.join(from, name);
    if (existsSync(source)) renameSync(source, path.join(to, name));
  }
}

/** Installs a checked update: copies data, swaps the program, records it. The caller restarts. */
export async function installChecked(checked: Checked, by: string | null): Promise<UpdateEntry> {
  const from = installation().version;
  const dataCopy = await copyData(`before-${checked.version}`);
  const previous = dir("previous", `${stamp()}_${from}`);
  moveProgram(root(), previous);
  try {
    moveProgram(checked.staging, root());
  } catch (err) {
    // Put the old version back as it was.
    moveProgram(previous, root());
    throw err;
  }
  rmSync(dir("staging"), { recursive: true, force: true });
  prune(dir("previous"), 2);
  const entry: UpdateEntry = {
    at: new Date().toISOString(),
    by,
    from,
    to: checked.version,
    dataCopy,
    kind: "update",
  };
  writeState({ history: [entry, ...readState().history].slice(0, 50) });
  return entry;
}

/** The version that can be gone back to, if any. */
export function previousVersion(): {
  version: string;
  folder: string;
  dataCopy: string | null;
} | null {
  if (!existsSync(dir("previous"))) return null;
  const names = readdirSync(dir("previous")).sort();
  const last = names.at(-1);
  if (!last) return null;
  const folder = dir("previous", last);
  let version = last.split("_").at(-1) ?? "?";
  try {
    version = String(
      JSON.parse(readFileSync(path.join(folder, "package.json"), "utf8")).version ?? version,
    );
  } catch {
    // Keep the version from the folder name.
  }
  const latest = readState().history.find(
    (entry) => entry.kind === "update" && entry.from === version,
  );
  return { version, folder, dataCopy: latest?.dataCopy ?? null };
}

/**
 * Goes back to the previous version. With `restoreData`, data/ is also put back as it was before
 * the update (what changed since is set aside in updates/data-before, not deleted).
 */
export async function goBack(by: string | null, restoreData: boolean): Promise<UpdateEntry> {
  const here = installation();
  if (!here.updatable) throw new Error(here.reason!);
  const previous = previousVersion();
  if (!previous) throw new Error("There is no earlier version to go back to.");
  if (restoreData && (!previous.dataCopy || !existsSync(path.join(root(), previous.dataCopy)))) {
    throw new Error("The data from before that update is no longer kept. Go back without it.");
  }
  const current = dir("previous", `${stamp()}_${here.version}`);
  moveProgram(root(), current);
  moveProgram(previous.folder, root());
  rmSync(previous.folder, { recursive: true, force: true });
  let dataCopy: string | null = null;
  if (restoreData && previous.dataCopy) {
    dataCopy = await copyData(`replaced-going-back-to-${previous.version}`);
    // Copied beside data/ first, then swapped in by renames (audit C-7): a crash or a full disk
    // during the copy leaves data/ as it was, never no data/ at all.
    const data = path.join(root(), "data");
    const incoming = path.join(root(), "data.going-back");
    const outgoing = path.join(root(), "data.replaced");
    rmSync(incoming, { recursive: true, force: true });
    rmSync(outgoing, { recursive: true, force: true });
    await cp(path.join(root(), previous.dataCopy), incoming, {
      recursive: true,
      preserveTimestamps: true,
    });
    // The config backups weren't in the copy (E-9): the ones there now stay, moved across.
    const configNow = path.join(data, CONFIG_BACKUPS);
    if (existsSync(configNow)) {
      mkdirSync(path.dirname(path.join(incoming, CONFIG_BACKUPS)), { recursive: true });
      rmSync(path.join(incoming, CONFIG_BACKUPS), { recursive: true, force: true });
      renameSync(configNow, path.join(incoming, CONFIG_BACKUPS));
    }
    if (existsSync(data)) renameSync(data, outgoing);
    renameSync(incoming, data);
    rmSync(outgoing, { recursive: true, force: true });
  }
  const entry: UpdateEntry = {
    at: new Date().toISOString(),
    by,
    from: here.version,
    to: previous.version,
    dataCopy,
    kind: "back",
  };
  writeState({ history: [entry, ...readState().history].slice(0, 50) });
  return entry;
}

export function updateHistory(): UpdateEntry[] {
  return readState().history;
}

/** Most an update file may be: far more than any release. */
export const MAX_UPDATE_BYTES = 400 * 1024 * 1024;

/**
 * Saves an uploaded or downloaded update file in updates/incoming as it arrives, never holding it
 * all in memory, and stops as soon as it passes the size limit (audit E-11, S-23). With a checksum,
 * a file that doesn't match is refused. Returns its path.
 */
export async function saveIncomingStream(
  body: ReadableStream<Uint8Array>,
  expectedSha256?: string | null,
): Promise<string> {
  const { createWriteStream } = await import("node:fs");
  rmSync(dir("incoming"), { recursive: true, force: true });
  mkdirSync(dir("incoming"), { recursive: true });
  const file = dir("incoming", "update.tar.gz");
  const part = `${file}.part`;
  const out = createWriteStream(part, { mode: 0o600 });
  const hash = createHash("sha256");
  let size = 0;
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_UPDATE_BYTES)
        throw new Error("That file is far bigger than a PortBee release.");
      hash.update(value);
      if (!out.write(value))
        await new Promise<void>((resolve) => out.once("drain", () => resolve()));
    }
    await new Promise<void>((resolve, reject) =>
      out.end((err?: Error | null) => (err ? reject(err) : resolve())),
    );
    if (!size) throw new Error("The file was empty.");
    if (expectedSha256 && hash.digest("hex") !== expectedSha256)
      throw new Error("The downloaded file doesn't match the release's checksum. Try again.");
    renameSync(part, file);
    return file;
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    out.destroy();
    rmSync(part, { force: true });
    throw err;
  }
}

/** After the answer has gone out: exit so the launcher (or systemd, Docker) starts the new version. */
export function restartSoon() {
  setTimeout(() => process.exit(75), 800).unref?.();
}
