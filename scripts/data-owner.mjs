/**
 * Keeps PortBee's files owned by the user who runs it.
 *
 * A file PortBee saves belongs to whoever runs it. Started once with sudo in a folder that belongs
 * to a normal user, it saves users.json, storage.json and the rest as root (most of them readable
 * by their owner only), and every later start without sudo fails with "permission denied" (EACCES).
 *
 * - rootInUserFolder: started as root in a folder that belongs to someone else, PortBee stops
 *   before it saves anything, unless PORTBEE_ALLOW_ROOT=1 says that is meant.
 * - foreignFiles: started as a normal user, it finds files in data/ it can't use, and says the one
 *   command that gives them back.
 */
import { accessSync, constants, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";

/** The name of the user with this id, from /etc/passwd, or "uid N". */
export function userName(uid, passwd = readPasswd()) {
  for (const line of passwd.split("\n")) {
    const [name, , id] = line.split(":");
    if (name && Number(id) === uid && id !== "") return name;
  }
  return `uid ${uid}`;
}

function readPasswd() {
  try {
    return readFileSync("/etc/passwd", "utf8");
  } catch {
    return "";
  }
}

const quote = (file) => (/^[\w@%+=:,./-]+$/.test(file) ? file : `'${file.replace(/'/g, "'\\''")}'`);

/** The command that gives the data folder back to a user ("malik:", or "1000:1000"). */
export function chownCommand(owner, dataDir) {
  return `sudo chown -R ${owner} ${quote(dataDir)}`;
}

/**
 * When PortBee runs as root in a folder whose data (or, before the first start, the folder itself)
 * belongs to another user: that user's name and id. Otherwise null.
 */
export function rootInUserFolder({
  uid = process.getuid?.(),
  folder = process.cwd(),
  env = process.env,
} = {}) {
  if (uid !== 0 || env.PORTBEE_ALLOW_ROOT === "1") return null;
  const dataDir = path.join(folder, "data");
  let owner;
  try {
    owner = statSync(dataDir).uid;
  } catch {
    try {
      owner = statSync(folder).uid;
    } catch {
      return null;
    }
  }
  return owner === 0 ? null : { uid: owner, name: userName(owner) };
}

/**
 * Files and folders in the data folder that this user can't use, because they belong to someone
 * else (usually root, after a start with sudo). Folders on another disk (mounted shares) are left
 * out, and the search stops after `limit` entries.
 */
export function foreignFiles(
  dataDir,
  { uid = process.getuid?.(), limit = 50_000, access = accessSync } = {},
) {
  /** @type {string[]} */
  const found = [];
  if (uid === undefined || uid === 0) return found;
  let top;
  try {
    top = lstatSync(dataDir);
  } catch {
    return found;
  }
  let seen = 0;
  /** @param {string} entry @param {import("node:fs").Stats} info */
  const check = (entry, info) => {
    if (info.uid === uid || info.isSymbolicLink()) return;
    try {
      access(
        entry,
        info.isDirectory()
          ? constants.R_OK | constants.W_OK | constants.X_OK
          : constants.R_OK | constants.W_OK,
      );
    } catch {
      found.push(entry);
    }
  };
  /** @param {string} dir */
  const walk = (dir) => {
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      return; // reported by its own check
    }
    for (const name of names) {
      if (++seen > limit) return;
      const entry = path.join(dir, name);
      let info;
      try {
        info = lstatSync(entry);
      } catch {
        continue;
      }
      check(entry, info);
      if (info.isDirectory() && info.dev === top.dev) walk(entry);
    }
  };
  check(dataDir, top);
  if (top.isDirectory()) walk(dataDir);
  return found;
}

/**
 * The checks start.mjs and cert.mjs make before they save anything: stops with a clear message
 * when the files would end up (or already are) owned by someone else.
 */
export function checkDataOwner({ folder = process.cwd(), what = "PortBee" } = {}) {
  const dataDir = path.join(folder, "data");
  const root = rootInUserFolder({ folder });
  if (root) {
    console.error(
      [
        "",
        `  ${what} was started as root (with sudo), but this PortBee folder belongs to ${root.name}.`,
        "  Anything it saved would belong to root, and PortBee would then fail with",
        `  "permission denied" (EACCES) every time it runs without sudo. Nothing was changed.`,
        "",
        "  Start it without sudo instead:  npm start",
        "  Port 80 or 443, ICMP traceroute or mounting shares without root: install it as a service,",
        "  sudo ./scripts/install/install.sh (see README, Install on a server).",
        "  To run it as root anyway: PORTBEE_ALLOW_ROOT=1",
        "",
      ].join("\n"),
    );
    process.exit(1);
  }
  const foreign = foreignFiles(dataDir);
  if (foreign.length) {
    let me = `uid ${process.getuid?.()}`;
    let owner = `${process.getuid?.()}:${process.getgid?.()}`;
    try {
      me = userInfo().username;
      owner = `${me}:`;
    } catch {
      // no name for this user (a container started with --user): the numbers do
    }
    const shown = foreign.slice(0, 5).map((file) => `    ${path.relative(folder, file) || file}`);
    if (foreign.length > 5) shown.push(`    and ${foreign.length - 5} more`);
    // Not root's: most likely the service's own user (installed in this folder by install.sh).
    const others = [
      ...new Set(
        foreign.flatMap((file) => {
          try {
            const { uid } = lstatSync(file);
            return uid === 0 ? [] : [userName(uid)];
          } catch {
            return [];
          }
        }),
      ),
    ];
    const service = others.length
      ? [
          `  They belong to ${others.join(", ")}. If PortBee is installed here as a service, it runs as`,
          "  that user: start it with  sudo systemctl start portbee  instead, and leave the files as they are.",
          "",
        ]
      : [];
    console.error(
      [
        "",
        `  ${what} can't use some of its files: they belong to another user (usually root, after`,
        `  PortBee was started once with sudo), so ${me} can't read or change them:`,
        ...shown,
        "",
        ...service,
        `  ${others.length ? "Otherwise, give" : "Give"} them back to ${me} with this command, then start PortBee again (without sudo):`,
        "",
        `    ${chownCommand(owner, path.resolve(dataDir))}`,
        "",
      ].join("\n"),
    );
    process.exit(1);
  }
}
