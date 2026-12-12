import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { access, constants as fsConstants, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import path from "node:path";

/**
 * Network shares mounted on this (Linux) server: finding the ones already there, and mounting a
 * share for PortBee when its details are given on the Storage page.
 *
 * Found from /proc/self/mounts (always readable: what is mounted now) and /etc/fstab (what is set
 * up to be mounted; some servers don't let PortBee read it). Only the address, the folder and the
 * type are ever shown: fstab options can hold a password.
 *
 * Mounting needs root. PortBee runs mount itself when it is root, or through `sudo -n` (no
 * password prompt) when it is allowed to; otherwise the message says what to run once instead.
 */
export const NETWORK_TYPES = ["cifs", "smb3", "smbfs", "nfs", "nfs4"] as const;

export type FoundMount = {
  /** //fileserver/backups, or nas:/export for NFS. */
  source: string;
  /** The folder on this server. */
  mountPoint: string;
  type: string;
  /** Mounted right now. */
  mounted: boolean;
  /** Set up in /etc/fstab. */
  inFstab: boolean;
};

export type MountListing = {
  mounts: FoundMount[];
  /** read: fstab was read; unreadable: no permission (or another error); missing: there is none. */
  fstab: "read" | "unreadable" | "missing";
  /** Who PortBee runs as, for the mount options and the commands to run. */
  runAs: { user: string; uid: number; gid: number; root: boolean };
};

export type MountType = "cifs" | "nfs";

export type MountOptions = {
  type: MountType;
  /** //fileserver/backups (\\fileserver\backups is fine too), or nas:/export. */
  source: string;
  mountPoint: string;
  /** cifs: user, or DOMAIN\user. Empty: guest. */
  user: string;
  password: string | null;
  /** cifs: 3.1.1, 3.0, 2.1, 2.0 or 1.0; empty lets the two sides agree. */
  version: string;
  /** More mount options, comma-separated, e.g. seal or sec=krb5. */
  extra: string;
};

/** `input`: written to the command's standard input (the share's account, for the helper). */
type Run = (
  cmd: string,
  args: string[],
  input?: string,
) => Promise<{ code: number; stdout: string; stderr: string }>;

const defaultRun: Run = (cmd, args, input) =>
  new Promise((resolve) => {
    const child = execFile(cmd, args, { timeout: 60_000 }, (err, stdout, stderr) => {
      const code = err
        ? typeof (err as { code?: unknown }).code === "number"
          ? (err as { code: number }).code
          : -1
        : 0;
      const missing = (err as NodeJS.ErrnoException | null)?.code === "ENOENT";
      resolve({
        code,
        stdout: `${stdout ?? ""}`,
        stderr: missing ? `ENOENT ${cmd}` : `${stderr ?? ""}${err && !stderr ? err.message : ""}`,
      });
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input ?? "");
  });

let run: Run = defaultRun;
let files = { mounts: "/proc/self/mounts", fstab: "/etc/fstab" };
let who: MountListing["runAs"] | null = null;

/** For tests: pretend files, commands and user. */
export function setMountEnvForTests(
  next: { run?: Run; mounts?: string; fstab?: string; runAs?: MountListing["runAs"] } | null,
) {
  run = next?.run ?? defaultRun;
  files = { mounts: next?.mounts ?? "/proc/self/mounts", fstab: next?.fstab ?? "/etc/fstab" };
  who = next?.runAs ?? null;
  mounting.clear();
  tries.length = 0;
}

export function runAs(): MountListing["runAs"] {
  if (who) return who;
  const uid = process.getuid?.() ?? 0;
  const gid = process.getgid?.() ?? 0;
  let user = String(uid);
  try {
    user = userInfo().username;
  } catch {
    // No name for this uid (a container): the number does.
  }
  return { user, uid, gid, root: uid === 0 };
}

/** fstab and mounts write a space as \040 (and a tab, newline and backslash the same way). */
const unescape = (text: string) =>
  text.replace(/\\([0-7]{3})/g, (_all, oct: string) =>
    String.fromCharCode(Number.parseInt(oct, 8)),
  );
const escape = (text: string) =>
  text.replace(/[\\ \t\n]/g, (ch) => `\\${ch.charCodeAt(0).toString(8).padStart(3, "0")}`);

/** The same share however it was typed: slashes, case of the server name, a trailing slash. */
export function sameSource(a: string, b: string): boolean {
  const norm = (text: string) => {
    const t = text.trim().replace(/\\/g, "/").replace(/\/+$/, "");
    return t.startsWith("//") ? t.toLowerCase() : t;
  };
  return norm(a) === norm(b);
}

const tidyFolder = (folder: string) => (folder.length > 1 ? folder.replace(/\/+$/, "") : folder);

function parseTable(text: string): { source: string; mountPoint: string; type: string }[] {
  const out: { source: string; mountPoint: string; type: string }[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [source, mountPoint, type] = line.split(/\s+/);
    if (!source || !mountPoint || !type) continue;
    out.push({ source: unescape(source), mountPoint: tidyFolder(unescape(mountPoint)), type });
  }
  return out;
}

const isNetwork = (type: string) => (NETWORK_TYPES as readonly string[]).includes(type);

async function mountedNow() {
  try {
    return parseTable(await readFile(files.mounts, "utf8"));
  } catch {
    return [];
  }
}

/** The network shares mounted now or set up in /etc/fstab. */
export async function listMounts(): Promise<MountListing> {
  const now = (await mountedNow()).filter((entry) => isNetwork(entry.type));
  let fstab: MountListing["fstab"] = "read";
  let table: { source: string; mountPoint: string; type: string }[] = [];
  try {
    table = parseTable(await readFile(files.fstab, "utf8")).filter((entry) =>
      isNetwork(entry.type),
    );
  } catch (err) {
    fstab = (err as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable";
  }
  const mounts: FoundMount[] = now.map((entry) => ({
    ...entry,
    mounted: true,
    inFstab: table.some((t) => t.mountPoint === entry.mountPoint),
  }));
  for (const entry of table) {
    if (!mounts.some((m) => m.mountPoint === entry.mountPoint))
      mounts.push({ ...entry, mounted: false, inFstab: true });
  }
  return {
    mounts: mounts.sort((a, b) => a.mountPoint.localeCompare(b.mountPoint)),
    fstab,
    runAs: runAs(),
  };
}

/** \\server\share or //server/share as mount.cifs wants it. */
export function cifsSource(source: string): string {
  return source.trim().replace(/\\/g, "/").replace(/\/+$/, "");
}

/**
 * Folders shares may be mounted in: the same list the root helper uses (/etc/portbee/mount-places,
 * one per line; default /srv/portbee-shares only). PORTBEE_MOUNT_PLACES (colon-separated)
 * replaces it, for tests.
 */
export function mountPlaces(): string[] {
  if (process.env.PORTBEE_MOUNT_PLACES)
    return process.env.PORTBEE_MOUNT_PLACES.split(":").filter(Boolean);
  try {
    const listed = readFileSync("/etc/portbee/mount-places", "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
    if (listed.length) return listed;
  } catch {
    // No list: the defaults.
  }
  return ["/srv/portbee-shares"];
}

/** The folder with any links followed, also when the folder itself doesn't exist yet. */
function resolvedFolder(folder: string): string {
  let existing = path.resolve(folder);
  const rest: string[] = [];
  while (!existsSync(existing) && existing !== path.dirname(existing)) {
    rest.unshift(path.basename(existing));
    existing = path.dirname(existing);
  }
  let real = existing;
  try {
    real = realpathSync(existing);
  } catch {
    // Unreadable: compare as written.
  }
  return path.join(real, ...rest);
}

/** Extra options a share may have (the rest are refused: they could change what the mount can do). */
const SAFE_OPTIONS: Record<"cifs" | "nfs", RegExp> = {
  cifs: /^(seal|ro|rw|soft|hard|noserverino|nounix|nobrl|(vers|sec|domain|iocharset|port|cache|actimeo|rsize|wsize)=[A-Za-z0-9_.:@+-]+)$/,
  nfs: /^(ro|rw|soft|hard|nolock|noatime|(vers|nfsvers|proto|port|sec|timeo|retrans|rsize|wsize)=[A-Za-z0-9_.:+-]+)$/,
};

export function checkMountOptions(o: MountOptions): void {
  if (o.type === "cifs" && !/^\/\/[^/\s]+\/[^/]+/.test(cifsSource(o.source)))
    throw new Error("Enter the share's address, like //fileserver/backups.");
  if (o.type === "nfs" && !/^[^\s:/]+:\/\S*$/.test(o.source.trim()))
    throw new Error("Enter the NFS export, like nas:/volume1/backups.");
  const point = o.mountPoint.trim();
  if (!point.startsWith("/") || point === "/" || /(^|\/)\.\.?(\/|$)/.test(point))
    throw new Error(
      "Enter the folder to mount it on, a full path like /srv/portbee-shares/backups.",
    );
  if (
    /^\/(bin|boot|dev|etc|lib|lib64|proc|root|run|sbin|sys|usr|var)?\/?$/.test(point) ||
    /^\/(bin|boot|dev|etc|lib|lib64|proc|sbin|sys|usr)\//.test(point)
  ) {
    throw new Error("Mount it on a folder of its own, like /srv/portbee-shares/backups.");
  }
  if (o.version && !["3.1.1", "3.0", "2.1", "2.0", "1.0"].includes(o.version))
    throw new Error("Unknown SMB version.");
  if (o.extra && !/^[A-Za-z0-9_.=:/@+-]+(,[A-Za-z0-9_.=:/@+-]+)*$/.test(o.extra.trim())) {
    throw new Error(
      "Extra options are comma-separated, like seal,sec=ntlmssp (letters, digits and . _ = : / @ + - only).",
    );
  }
  if (/(^|,)(user(name)?|pass(word)?|cred[a-z]*|uid|gid)=/i.test(o.extra)) {
    throw new Error("Enter the account in its own boxes, not in the extra options.");
  }
  // The same rules as the root helper, also when PortBee mounts by itself as root (audit S-3):
  // only in the allowed places, and only options that can't change what the mount may do.
  const real = resolvedFolder(point);
  const places = mountPlaces();
  if (!places.some((place) => real.startsWith(`${resolvedFolder(place).replace(/\/+$/, "")}/`))) {
    throw new Error(
      `Mount it in a folder inside ${places.join(", ")} (an admin can change this list in /etc/portbee/mount-places).`,
    );
  }
  const extras = o.extra.trim() ? o.extra.trim().split(",") : [];
  const unsafe = extras.find((option) => !SAFE_OPTIONS[o.type].test(option));
  if (unsafe) {
    throw new Error(
      `The extra option "${unsafe}" isn't allowed. Allowed: ${o.type === "cifs" ? "seal, ro, rw, soft, hard, noserverino, nounix, nobrl, vers=, sec=, domain=, iocharset=, port=, cache=, actimeo=, rsize=, wsize=" : "ro, rw, soft, hard, nolock, noatime, vers=, nfsvers=, proto=, port=, sec=, timeo=, retrans=, rsize=, wsize="}.`,
    );
  }
}

/** cifs: DOMAIN\user or user@domain stays as typed in username; DOMAIN\user is split. */
function splitUser(user: string): { name: string; domain: string } {
  const back = user.trim().match(/^([^\\]+)\\(.+)$/);
  return back ? { domain: back[1], name: back[2] } : { domain: "", name: user.trim() };
}

/** Never programs, devices or set-user-ID files from a share: always last, so nothing undoes them. */
const LOCKED_DOWN = ["nosuid", "nodev", "noexec"];

/** `credentials`: a credentials file, "stdin" when the helper is given the account itself, or none (guest). */
function optionList(o: MountOptions, credentials: string | null): string[] {
  const me = runAs();
  const extra = o.extra.trim() ? o.extra.trim().split(",") : [];
  if (o.type === "nfs") return [...extra, ...LOCKED_DOWN];
  return [
    ...(credentials === "stdin" ? [] : [credentials ? `credentials=${credentials}` : "guest"]),
    `uid=${me.uid}`,
    `gid=${me.gid}`,
    "file_mode=0600",
    "dir_mode=0700",
    ...(o.version ? [`vers=${o.version}`] : []),
    ...extra,
    ...LOCKED_DOWN,
  ];
}

/** What to run (or put in /etc/fstab) by hand when PortBee can't mount it itself. */
export function manualSetup(o: MountOptions): {
  commands: string;
  fstab: string;
  credentialsFile: string | null;
} {
  const point = tidyFolder(o.mountPoint.trim());
  const source = o.type === "cifs" ? cifsSource(o.source) : o.source.trim();
  const credFile = o.type === "cifs" && o.user.trim() ? "/etc/portbee-share.cred" : null;
  const options = optionList(o, credFile);
  const opts = [...options, "_netdev", "nofail"].join(",");
  const { name, domain } = splitUser(o.user);
  const credentialsFile = credFile
    ? `username=${name}\npassword=<the password>${domain ? `\ndomain=${domain}` : ""}`
    : null;
  return {
    commands: `sudo mkdir -p ${point} && sudo mount ${point}`,
    fstab: `${escape(source)} ${escape(point)} ${o.type} ${opts} 0 0`,
    credentialsFile,
  };
}

function explain(stderr: string, o: MountOptions): string {
  const text = stderr.trim();
  const me = runAs();
  const share = o.type === "cifs" ? cifsSource(o.source) : o.source.trim();
  const setup = manualSetup(o);
  const byHand = `Or set it up once yourself: add this line to /etc/fstab${setup.credentialsFile ? " (and put the username and password in /etc/portbee-share.cred, readable by root only)" : ""}: ${setup.fstab}, run ${setup.commands}, then choose "Already mounted on this server".`;
  if (inContainer()) {
    return `PortBee runs in a container, which doesn't mount shares itself. Mount the share on the server (the host) and give it to the container as a volume, then choose "Already mounted on this server". ${byHand}`;
  }
  if (/portbee-mount: /.test(text))
    return `${text.replace(/^.*portbee-mount: /s, "Not allowed: ").trim()}.`;
  if (
    /ENOENT sudo/.test(text) ||
    /a password is required|not in the sudoers|may not run sudo|not allowed to execute|only root|must be superuser|Operation not permitted/i.test(
      text,
    )
  ) {
    return `Mounting needs root, and PortBee runs as ${me.user}. Let it mount shares by running PortBee's installer with --allow-mount (sudo ./scripts/install/install.sh --allow-mount), which allows only a small helper that mounts shares. ${byHand}`;
  }
  if (/ENOENT mount/.test(text)) return `There is no mount command on this server. ${byHand}`;
  if (
    /unknown filesystem type|wrong fs type|No such device|bad option.*helper program/i.test(text)
  ) {
    return o.type === "cifs"
      ? `This server can't mount Windows shares yet: install cifs-utils (apt install cifs-utils, or dnf install cifs-utils), then try again.`
      : `This server can't mount NFS yet: install nfs-common (apt) or nfs-utils (dnf), then try again.`;
  }
  if (/error\(13\)|Permission denied/i.test(text))
    return `The file server refused ${o.user.trim() ? `the account ${o.user.trim()} or its password` : "a guest sign-in"} for ${share}.`;
  if (/error\(2\)|No such file or directory/i.test(text))
    return `The file server has no share ${share}, or the address is wrong.`;
  if (
    /error\(11[23]\)|Host is down|No route to host|could not resolve|Unable to find suitable address|Connection timed out|error\(110\)/i.test(
      text,
    )
  ) {
    return `Can't reach the file server for ${share}. Check the name, and that port ${o.type === "cifs" ? "445" : "2049"} is open from this server.`;
  }
  if (/error\(95\)|Operation not supported|error\(22\)|Invalid argument/i.test(text)) {
    return `The file server and this server couldn't agree on how to connect. Try another SMB version (3.0 or 2.1 usually work), and check the extra options. (${text})`;
  }
  return `Could not mount ${share} on ${o.mountPoint.trim()}: ${text || "mount failed"}. ${byHand}`;
}

/**
 * The root helper install.sh --allow-mount puts in place: it mounts shares and nothing else
 * (cifs/nfs, only in allowed folders, nosuid/nodev/noexec), and sudo allows only it.
 */
export const MOUNT_HELPER = "/usr/local/libexec/portbee-mount";
const helperPath = () => process.env.PORTBEE_MOUNT_HELPER ?? MOUNT_HELPER;

/** The root helper is installed, and PortBee isn't root itself: mounting goes through it. */
const viaHelper = () => !runAs().root && existsSync(helperPath());

/** mount: as root directly; otherwise through the helper (sudo -n), or plain mount through sudo. */
async function runMount(args: string[], input?: string) {
  if (runAs().root) return run("mount", args);
  return viaHelper()
    ? run("sudo", ["-n", helperPath(), ...args], input)
    : run("sudo", ["-n", "mount", ...args]);
}

/** In a container, PortBee can't mount (it would need more privileges than it should have). */
export function inContainer(): boolean {
  return existsSync("/.dockerenv") || existsSync("/run/.containerenv");
}

const mounting = new Map<string, Promise<void>>();

/**
 * Makes sure the share is mounted on its folder: nothing to do when it already is, an error when
 * something else is mounted there, otherwise mount it (once at a time per folder).
 */
export function ensureMounted(o: MountOptions): Promise<void> {
  checkMountOptions(o);
  const point = tidyFolder(o.mountPoint.trim());
  const running = mounting.get(point);
  if (running) return running;
  const job = (async () => {
    const source = o.type === "cifs" ? cifsSource(o.source) : o.source.trim();
    const there = (await mountedNow()).filter((entry) => entry.mountPoint === point).at(-1);
    if (there) {
      if (sameSource(there.source, source)) return;
      throw new Error(
        `Something else is mounted on ${point} (${there.source}). Choose another folder to mount it on.`,
      );
    }
    try {
      await mkdir(point, { recursive: true });
    } catch {
      // Not allowed (it is in a root-owned place and PortBee isn't root): mount through sudo makes no folder,
      // so it says what to do.
    }
    let credentials: string | null = null;
    try {
      const account = o.type === "cifs" && o.user.trim() ? splitUser(o.user) : null;
      const accountText = account
        ? `username=${account.name}\npassword=${o.password ?? ""}\n${account.domain ? `domain=${account.domain}\n` : ""}`
        : "";
      let result;
      if (account && viaHelper()) {
        // The helper reads the account itself and writes it where only root can read it (S-4b):
        // PortBee never names a file for root to open.
        result = await runMount(
          [
            "-t",
            o.type,
            source,
            point,
            "-o",
            optionList(o, "stdin").join(","),
            "--credentials-stdin",
          ],
          accountText,
        );
      } else {
        if (account) {
          credentials = path.join(
            process.cwd(),
            "data",
            `.share-${randomBytes(6).toString("hex")}.cred`,
          );
          await mkdir(path.dirname(credentials), { recursive: true });
          // A file, not password= in the options: those show in the process list.
          await writeFile(credentials, accountText, { mode: 0o600 });
        }
        result = await runMount([
          "-t",
          o.type,
          source,
          point,
          "-o",
          optionList(o, credentials).join(","),
        ]);
      }
      if (result.code !== 0) throw new Error(explain(result.stderr || result.stdout, o));
    } finally {
      if (credentials) await rm(credentials, { force: true });
    }
    if (!(await mountedNow()).some((entry) => entry.mountPoint === point)) {
      throw new Error(`mount reported success, but ${point} isn't mounted.`);
    }
  })();
  mounting.set(point, job);
  return job.finally(() => mounting.delete(point));
}

/**
 * A folder on a share set up in /etc/fstab: when that share isn't mounted (after a reboot, or the
 * file server was down), mount it, or refuse. Writing to the folder then would quietly fill the
 * empty folder underneath on this server's own disk.
 */
export async function ensureFolderMounted(folder: string): Promise<void> {
  const target = tidyFolder(folder);
  let table: { source: string; mountPoint: string; type: string }[];
  try {
    table = parseTable(await readFile(files.fstab, "utf8")).filter((entry) =>
      isNetwork(entry.type),
    );
  } catch {
    return;
  }
  const entry = table
    .filter((t) => target === t.mountPoint || target.startsWith(`${t.mountPoint}/`))
    .sort((a, b) => b.mountPoint.length - a.mountPoint.length)[0];
  if (!entry) return;
  if ((await mountedNow()).some((m) => m.mountPoint === entry.mountPoint)) return;
  // Through the helper, only shares listed in /etc/fstab inside the allowed places (C-3).
  const result = viaHelper()
    ? await runMount(["--fstab", entry.mountPoint])
    : await runMount([entry.mountPoint]);
  if (result.code === 0 && (await mountedNow()).some((m) => m.mountPoint === entry.mountPoint))
    return;
  const me = runAs();
  throw new Error(
    `The share ${entry.source} (in /etc/fstab) isn't mounted on ${entry.mountPoint} right now, and PortBee (running as ${me.user}) couldn't mount it${result.stderr.trim() ? `: ${result.stderr.trim()}` : ""}. Run sudo mount ${entry.mountPoint}, or let PortBee mount it with its details.`,
  );
}

// ---- Sync with existing mounts --------------------------------------------------------------------

export type SyncResult = {
  /** Shares in /etc/fstab that weren't mounted before. */
  wanted: { source: string; mountPoint: string }[];
  /** The ones mounted by this sync. */
  mounted: string[];
  /** Still not mounted, with why when it's known. */
  left: { source: string; mountPoint: string; reason: string | null }[];
  /** Some are left, and the root password could mount them (it wasn't given, or it was wrong). */
  needsPassword: boolean;
  /** Whether a root password can work here at all (not under a service that forbids it). */
  passwordPossible: boolean;
  /** Why it can't, when it can't. */
  passwordWhyNot: string | null;
  /**
   * Every network share in /etc/fstab after the sync: whether it is mounted, and whether PortBee can
   * write at its top (null: not mounted, or it couldn't be checked).
   */
  shares: { source: string; mountPoint: string; mounted: boolean; writable: boolean | null }[];
  /** Mounted shares PortBee can't write to, with what to change. */
  cantWrite: { mountPoint: string; fix: string }[];
};

/** A share's password prompt answered by nobody: mount waits for it, so it's stopped and named. */
const SHARE_ASKED = "PORTBEE: the share asked for a password";

/** The command run as root with the password: mount every network share in /etc/fstab not mounted yet. */
const SU_COMMAND = "su root -c 'mount -a -t cifs,smb3,nfs,nfs4'";
type SuRun = (password: string) => Promise<{ code: number; output: string }>;

/**
 * Runs SU_COMMAND, answering su's password prompt. su only reads a password from a terminal, so it
 * runs under `script` (util-linux), which gives it one. The password is written to su once, when
 * it asks, and goes nowhere else: not to a file, the log, the audit log or the answer (any echo of
 * it is blanked out of the output). Nothing keeps it after this returns.
 */
export function suWithPassword(
  password: string,
  command = SU_COMMAND,
): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    const child = spawn("script", ["-qec", command, "/dev/null"], {
      env: { PATH: process.env.PATH ?? "/usr/sbin:/usr/bin:/sbin:/bin", LC_ALL: "C", TERM: "dumb" },
    });
    let out = "";
    let sent = false;
    let asked = false;
    const timer = setTimeout(() => child.kill("SIGKILL"), 45_000);
    const onData = (chunk: Buffer) => {
      const text = chunk.toString();
      out = (out + text).slice(-65_536);
      if (!sent && /password[^:\n]*:\s*$/i.test(out)) {
        sent = true;
        child.stdin.write(`${password}\n`);
      } else if (sent && !asked && /password for[^:\n]*:\s*$/i.test(out)) {
        // mount.cifs asking for the share's own password (no credentials in /etc/fstab): it would
        // wait until the time-out. The root password is never given to it.
        asked = true;
        out += `\n${SHARE_ASKED}\n`;
        child.kill("SIGKILL");
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.stdin.on("error", () => undefined);
    child.on("error", (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      resolve({ code: -1, output: err.code === "ENOENT" ? "ENOENT script" : err.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      child.stdin.destroy();
      resolve({ code: code ?? -1, output: password ? out.split(password).join("") : out });
    });
  });
}
const defaultSu: SuRun = (password) => suWithPassword(password);
let su: SuRun = defaultSu;
export function setSuForTests(next: SuRun | null) {
  su = next ?? defaultSu;
}

/** Under a service with NoNewPrivileges, su can't become root, whatever the password. */
function noNewPrivileges(): boolean {
  if (process.env.PORTBEE_NO_NEW_PRIVS !== undefined)
    return process.env.PORTBEE_NO_NEW_PRIVS === "1";
  try {
    return /^NoNewPrivs:\s*1$/m.test(readFileSync("/proc/self/status", "utf8"));
  } catch {
    return false;
  }
}

/** Wrong root passwords in a row, so the button can't be used to guess it. */
const tries: number[] = [];
const MAX_TRIES = 5;
const TRY_WINDOW_MS = 15 * 60_000;

/**
 * Mounts the network shares in /etc/fstab that aren't mounted now (after a reboot, or when the file
 * server was down). As root, directly; otherwise through the share helper when it's installed
 * (install.sh --allow-mount: no password needed, only shares inside the allowed places); and for
 * what's left, with the root password when one is given, used for this one sync only.
 */
export async function syncFstabMounts(rootPassword: string | null): Promise<SyncResult> {
  // One sync at a time: two at once could mount the same share twice, and running su in parallel
  // would let more root passwords be tried than the limit allows. (Checked and set before any
  // await, so two requests can't both get past it.)
  if (syncing) throw new Error("A sync is already running. Wait for it to finish.");
  if (
    rootPassword &&
    [...rootPassword].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    throw new Error("The root password can't contain line breaks or other control characters.");
  syncing = true;
  try {
    return await syncOnce(rootPassword);
  } finally {
    syncing = false;
  }
}
let syncing = false;

async function syncOnce(rootPassword: string | null): Promise<SyncResult> {
  let table: { source: string; mountPoint: string; type: string }[];
  try {
    table = parseTable(await readFile(files.fstab, "utf8")).filter((entry) =>
      isNetwork(entry.type),
    );
  } catch (err) {
    throw new Error(
      (err as NodeJS.ErrnoException).code === "ENOENT"
        ? "This server has no /etc/fstab."
        : `PortBee (running as ${runAs().user}) can't read /etc/fstab.`,
      { cause: err },
    );
  }
  const isMounted = async () => new Set((await mountedNow()).map((entry) => entry.mountPoint));
  const before = await isMounted();
  const wanted = table
    .filter((entry) => !before.has(entry.mountPoint))
    .map(({ source, mountPoint }) => ({ source, mountPoint }));
  const reasons = new Map<string, string>();
  const me = runAs();
  const blocked = noNewPrivileges();
  const passwordWhyNot = me.root
    ? null
    : blocked
      ? "PortBee runs as a service that isn't allowed to become root, so a root password can't help. Run PortBee's installer with --allow-mount (sudo ./scripts/install/install.sh --allow-mount) to let it mount shares in its allowed folders, or run sudo mount -a on the server."
      : null;

  if (wanted.length && (me.root || viaHelper())) {
    for (const entry of wanted) {
      const result = me.root
        ? await runMount([entry.mountPoint])
        : await runMount(["--fstab", entry.mountPoint]);
      if (result.code !== 0) {
        const text = result.stderr.replace(/^portbee-mount:\s*/, "").trim();
        if (text) reasons.set(entry.mountPoint, text);
      }
    }
  }

  let after = await isMounted();
  if (
    rootPassword &&
    !me.root &&
    !blocked &&
    wanted.some((entry) => !after.has(entry.mountPoint))
  ) {
    const now = Date.now();
    while (tries.length && now - tries[0] > TRY_WINDOW_MS) tries.shift();
    if (tries.length >= MAX_TRIES) {
      throw new Error(
        "Too many wrong root passwords. Wait 15 minutes, or mount the shares on the server.",
      );
    }
    const result = await su(rootPassword);
    if (/ENOENT script/.test(result.output)) {
      throw new Error(
        "This server has no script command (util-linux), which PortBee needs to pass the password to su. Install util-linux, or run sudo mount -a on the server.",
      );
    }
    if (/authentication failure|incorrect password|sorry/i.test(result.output)) {
      tries.push(now);
      throw new Error("The root password is wrong.");
    }
    tries.length = 0;
    after = await isMounted();
    if (result.output.includes(SHARE_ASKED)) {
      for (const entry of wanted) {
        if (!after.has(entry.mountPoint) && !reasons.has(entry.mountPoint))
          reasons.set(
            entry.mountPoint,
            "it asked for the share's own password: add credentials=/root/.smbcredentials (a file with username= and password= lines) to its line in /etc/fstab",
          );
      }
    }
    for (const line of result.output.split(/\r?\n/)) {
      const text = line.trim();
      if (!text || /^password:?$/i.test(text)) continue;
      if (text === SHARE_ASKED) continue;
      for (const entry of wanted) {
        if (!after.has(entry.mountPoint) && text.includes(entry.mountPoint))
          reasons.set(entry.mountPoint, text);
      }
    }
  }

  const left = wanted
    .filter((entry) => !after.has(entry.mountPoint))
    .map((entry) => ({ ...entry, reason: reasons.get(entry.mountPoint) ?? null }));
  // A share mounted by root from /etc/fstab often belongs to root: PortBee's own user can't write.
  const shares: SyncResult["shares"] = [];
  const cantWrite: SyncResult["cantWrite"] = [];
  for (const entry of table) {
    if (shares.some((share) => share.mountPoint === entry.mountPoint)) continue;
    const mounted = after.has(entry.mountPoint);
    let writable: boolean | null = null;
    if (mounted) {
      try {
        await access(entry.mountPoint, fsConstants.W_OK);
        writable = true;
      } catch (err) {
        writable = ["EACCES", "EPERM", "EROFS"].includes((err as NodeJS.ErrnoException).code ?? "")
          ? false
          : null;
      }
    }
    shares.push({ source: entry.source, mountPoint: entry.mountPoint, mounted, writable });
    if (writable === false) {
      cantWrite.push({
        mountPoint: entry.mountPoint,
        fix: /^(cifs|smb)/.test(entry.type)
          ? `PortBee runs as ${me.user} and can't write to ${entry.mountPoint}. Add uid=${me.uid},gid=${me.gid} to the options of its line in /etc/fstab, then run sudo umount ${entry.mountPoint} and sync again. (If storage uses a folder inside it that ${me.user} can write to, that's fine.)`
          : `PortBee runs as ${me.user} (uid ${me.uid}) and can't write to ${entry.mountPoint}. Give that user write access on the NFS server, or use a folder inside it that it can write to.`,
      });
    }
  }
  return {
    shares,
    cantWrite,
    wanted,
    mounted: wanted.filter((entry) => after.has(entry.mountPoint)).map((entry) => entry.mountPoint),
    left,
    needsPassword: left.length > 0 && !me.root && !blocked,
    passwordPossible: me.root || !blocked,
    passwordWhyNot,
  };
}
