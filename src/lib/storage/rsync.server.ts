import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { appendCapped } from "../files/capped.ts";
import { checkKey, checkPrefix, type Backend } from "./backend.server.ts";
import { SshBackend } from "./ssh.server.ts";

/**
 * Storage over rsync, with the rsync program on this server (and on the other side):
 *
 *   ssh      rsync over SSH, with the same login as SFTP (password or private key). rsync's
 *            connection goes through a small bridge that signs in with PortBee's own SSH code
 *            (the one SFTP uses) and checks the server's key the same way: no ssh client or
 *            sshpass needed here, only rsync on both sides.
 *   daemon   an rsync server (a NAS "rsync service", rsyncd): rsync://user@host:873/module, with
 *            the module's user and password.
 *
 * One rsync run per file. Deleting one file is rsync --delete with a filter that matches only
 * that file, so nothing else can be touched.
 */
export type RsyncOptions =
  | {
      mode: "ssh";
      host: string;
      port: number;
      username: string;
      password: string | null;
      privateKey: string | null;
      passphrase: string | null;
      /** Full path on the server, e.g. /srv/portbee. */
      folder: string;
      /** The trusted key's fingerprint. null: accept any and report it (the Test button). */
      hostKey: string | null;
    }
  | {
      mode: "daemon";
      host: string;
      port: number;
      username: string;
      password: string | null;
      module: string;
      /** A folder inside the module ("portbee/"), or "" for the module's top. */
      folder: string;
    };

const TIMEOUT_MS = 120_000;

type Run = { code: number; out: string; err: string };

export class RsyncBackend implements Backend {
  private readonly options: RsyncOptions;
  /** A private folder for this connection: the SSH bridge and staging folders. */
  private work: string | null = null;
  private ready: Promise<void> | null = null;
  /** The key the server showed (rsync over SSH), for the Test button. */
  seenKey: string | null = null;

  constructor(options: RsyncOptions) {
    this.options = options;
  }

  /** Signs in once with SSH (checking the server's key), and prepares rsync's own connection. */
  open(): Promise<void> {
    this.ready ??= this.prepare().catch((err: unknown) => {
      this.ready = null;
      throw err;
    });
    return this.ready;
  }

  private async prepare() {
    // Short, private folder: SSH control sockets have a short path limit.
    this.work = await mkdtemp(path.join(tmpdir(), "pbrs-"));
    const o = this.options;
    if (o.mode !== "ssh") return;
    // The same sign-in and key check as SFTP: a wrong password or a changed key stops here,
    // with the same messages.
    const probe = new SshBackend({
      protocol: "sftp",
      host: o.host,
      port: o.port,
      username: o.username,
      password: o.password,
      privateKey: o.privateKey,
      passphrase: o.passphrase,
      folder: o.folder,
      hostKey: o.hostKey,
    });
    try {
      await probe.open();
      this.seenKey = probe.seenKey;
    } finally {
      probe.close();
    }
    // The bridge rsync runs instead of ssh. It loads PortBee's own SSH library by its full path,
    // so it works from the source and from a build alike.
    const ssh2 = pathToFileURL(createRequire(import.meta.url).resolve("ssh2")).href;
    await writeFile(path.join(this.work, "bridge.mjs"), BRIDGE.replace("__SSH2__", ssh2), {
      mode: 0o600,
    });
  }

  /** The base place as rsync writes it, ending in "/". */
  private base(): string {
    const o = this.options;
    // A name starting with - would be read as an rsync option (audit S-29). Refused when saved; checked again here.
    if (
      /^-/.test(o.username) ||
      /^-/.test(o.host) ||
      // eslint-disable-next-line no-control-regex -- finding control characters is the point
      /[\s\u0000-\u001f]/.test(`${o.username}${o.host}`)
    ) {
      throw new Error(
        "The storage's username or server name isn't allowed. Check it in Settings → Data storage.",
      );
    }
    if (o.mode === "ssh") return `${o.username}@${o.host}:${o.folder.replace(/\/+$/, "")}/`;
    const inside = o.folder.replace(/^\/+|\/+$/g, "");
    return `rsync://${encodeURIComponent(o.username)}@${o.host}:${o.port}/${o.module}/${inside ? `${inside}/` : ""}`;
  }

  /** How to run rsync: the command, its arguments before the paths, and its environment. */
  private command(): { file: string; args: string[]; env: NodeJS.ProcessEnv } {
    const o = this.options;
    const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: "C" };
    const args = ["--timeout=60"];
    if (o.mode === "daemon") {
      args.push("--contimeout=20");
      env.RSYNC_PASSWORD = o.password ?? "";
      return { file: "rsync", args, env };
    }
    // Sign-in details for the bridge, in its environment only (never on a command line).
    env.PORTBEE_RSYNC_SSH = Buffer.from(
      JSON.stringify({
        host: o.host,
        port: o.port,
        username: o.username,
        password: o.password,
        privateKey: o.privateKey,
        passphrase: o.passphrase,
        hostKey: this.seenKey,
      }),
    ).toString("base64");
    // -s: paths are sent to the other side as they are, not through its shell.
    args.push(
      "-s",
      "-e",
      `${quoteArg(process.execPath)} ${quoteArg(path.join(this.work!, "bridge.mjs"))}`,
    );
    return { file: "rsync", args, env };
  }

  private async rsync(extra: string[]): Promise<Run> {
    await this.open();
    const { file, args, env } = this.command();
    return new Promise<Run>((resolve, reject) => {
      const child = spawn(file, [...args, ...extra], { env, windowsHide: true });
      let out = "";
      let err = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
      child.stdout.on("data", (chunk: Buffer) => (out = appendCapped(out, chunk.toString())));
      child.stderr.on("data", (chunk: Buffer) => (err = appendCapped(err, chunk.toString())));
      child.on("error", (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        reject(
          new Error(
            error.code === "ENOENT"
              ? "rsync isn't installed on this PortBee server (on Linux: apt install rsync, or dnf install rsync)."
              : error.message,
          ),
        );
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? 1, out, err });
      });
    });
  }

  /** A run that must work: a plain message otherwise. */
  private async must(extra: string[]): Promise<Run> {
    const run = await this.rsync(extra);
    if (run.code !== 0) throw new Error(this.friendly(run));
    return run;
  }

  private friendly(run: Run): string {
    const text = run.err.trim();
    const o = this.options;
    // The bridge says what went wrong signing in, already in plain words.
    const bridge = text.match(/PORTBEE: (.+)/);
    if (bridge) return bridge[1];
    if (/auth failed on module/i.test(text))
      return "The rsync server refused the username or password.";
    if (/Unknown module/i.test(text))
      return o.mode === "daemon" ? `The rsync server has no module called "${o.module}".` : text;
    if (
      /Permission denied \(|Permission denied, please try again|Authentication failed/i.test(text)
    )
      return "The server refused the login.";
    if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(text))
      return "The storage server's key changed. Nothing was sent. If the server was really replaced, test it again and trust the new key.";
    if (/Connection refused/i.test(text)) return "Nothing answered on that port.";
    if (
      /Could not resolve hostname|Name or service not known|failed: Temporary failure in name resolution/i.test(
        text,
      )
    )
      return "That server name could not be found (DNS).";
    if (/timed out|timeout/i.test(text)) return "The server did not answer in time.";
    if (/rsync: (command )?not found|command not found/i.test(text) && o.mode === "ssh") {
      return "rsync isn't installed on the storage server (or the account can't run it).";
    }
    if (/read only/i.test(text)) return "The rsync module is read-only.";
    if (/Permission denied/i.test(text))
      return "The account can't write there (permission denied).";
    return (
      text.split("\n").filter(Boolean).slice(-2).join(" ") || `rsync stopped with code ${run.code}.`
    );
  }

  /**
   * For the Test button: rsync here, and (over SSH) the sign-in and rsync on the storage server,
   * each as its own step, so a failure says where.
   */
  async diagnose(): Promise<{ ok: boolean; text: string }[]> {
    const steps: { ok: boolean; text: string }[] = [];
    const local = await new Promise<string | null>((resolve) =>
      spawn("rsync", ["--version"], { windowsHide: true })
        .on("error", () => resolve(null))
        .stdout.on("data", (chunk: Buffer) => resolve(chunk.toString().split("\n")[0])),
    );
    if (!local) {
      steps.push({
        ok: false,
        text: "rsync isn't installed on this PortBee server (on Linux: apt install rsync, or dnf install rsync).",
      });
      return steps;
    }
    steps.push({
      ok: true,
      text: `This server: ${local.replace(/\s+protocol.*$/, "").replace(/\s+/g, " ")}.`,
    });
    if (this.options.mode !== "ssh") return steps;
    try {
      await this.open();
    } catch (err) {
      steps.push({ ok: false, text: err instanceof Error ? err.message : String(err) });
      return steps;
    }
    steps.push({
      ok: true,
      text: `Signed in to ${this.options.host}:${this.options.port} as ${this.options.username}. Server key: ${this.seenKey}`,
    });
    // Through the bridge, the way rsync will go.
    const { env } = this.command();
    const remote = await new Promise<{ code: number; out: string; err: string }>((resolve) => {
      const child = spawn(
        process.execPath,
        [path.join(this.work!, "bridge.mjs"), this.options.host, "rsync --version"],
        { env, windowsHide: true },
      );
      let out = "";
      let err = "";
      child.stdout.on("data", (chunk: Buffer) => (out = appendCapped(out, chunk.toString())));
      child.stderr.on("data", (chunk: Buffer) => (err = appendCapped(err, chunk.toString())));
      child.on("close", (code) => resolve({ code: code ?? 1, out, err }));
      child.on("error", (error) => resolve({ code: 1, out, err: error.message }));
    });
    steps.push(
      remote.code === 0
        ? {
            ok: true,
            text: `Storage server: ${remote.out
              .split("\n")[0]
              .replace(/\s+protocol.*$/, "")
              .replace(/\s+/g, " ")}.`,
          }
        : { ok: false, text: this.friendly(remote) },
    );
    return steps;
  }

  /** A missing file or folder on the other side (rsync's "some files could not be transferred"). */
  private static missing(run: Run): boolean {
    return (
      run.code === 23 &&
      /No such file or directory|change_dir .* failed|link_stat .* failed/i.test(run.err)
    );
  }

  async put(key: string, data: Buffer): Promise<void> {
    checkKey(key);
    await this.open();
    // The file goes into a private staging folder at its path, and that folder is sent: rsync
    // makes the folders it needs and touches nothing else.
    const stage = await mkdtemp(path.join(this.work!, "s"));
    try {
      const file = path.join(stage, ...key.split("/"));
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, data, { mode: 0o640 });
      await this.must([
        "-r",
        "-t",
        "--omit-dir-times",
        "--chmod=D750,F640",
        `${stage}/`,
        this.base(),
      ]);
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }

  async get(key: string): Promise<Buffer | null> {
    checkKey(key);
    await this.open();
    const stage = await mkdtemp(path.join(this.work!, "g"));
    try {
      const run = await this.rsync([`${this.base()}${key}`, `${stage}/`]);
      if (RsyncBackend.missing(run)) return null;
      if (run.code !== 0) throw new Error(this.friendly(run));
      return await readFile(path.join(stage, path.posix.basename(key)));
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }

  async list(prefix: string): Promise<string[]> {
    const start = checkPrefix(prefix);
    const run = await this.rsync(["-r", "--list-only", `${this.base()}${start}`]);
    if (RsyncBackend.missing(run)) return [];
    if (run.code !== 0) throw new Error(this.friendly(run));
    const keys: string[] = [];
    for (const line of run.out.split("\n")) {
      // drwxr-xr-x          4,096 2026/11/23 10:00:00 name
      const match = line.match(/^([-dlbcps])\S*\s+[\d,.]+\s+\S+\s+\S+\s(.+)$/);
      if (!match || match[1] !== "-") continue;
      keys.push(`${start}${match[2]}`);
    }
    return keys.sort();
  }

  async remove(key: string): Promise<void> {
    checkKey(key);
    const dir = path.posix.dirname(key);
    const inDir = dir === "." ? "" : `${dir}/`;
    // Already gone: nothing to do (and nothing is created by trying).
    if (!(await this.list(inDir)).includes(key)) return;
    await this.deleteIn(inDir, path.posix.basename(key), false);
    // Folders left empty are removed, up to (not including) the storage folder.
    let current = dir;
    while (current !== ".") {
      if ((await this.list(`${current}/`)).length) break;
      const parent = path.posix.dirname(current);
      await this.deleteIn(parent === "." ? "" : `${parent}/`, path.posix.basename(current), true);
      current = parent;
    }
  }

  /** Deletes one entry of a folder: an empty source, --delete, and a filter matching only it. */
  private async deleteIn(dir: string, name: string, folder: boolean) {
    const empty = await mkdtemp(path.join(this.work!, "e"));
    try {
      const pattern = `/${name.replace(/[*?[\\]/g, "\\$&")}${folder ? "/" : ""}`;
      await this.must([
        "-d",
        "--delete",
        "--omit-dir-times",
        `--include=${pattern}`,
        "--exclude=*",
        `${empty}/`,
        `${this.base()}${dir}`,
      ]);
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  }

  close() {
    const work = this.work;
    this.work = null;
    this.ready = null;
    if (!work) return;
    void rm(work, { recursive: true, force: true });
  }
}

/** A shell-safe argument for rsync's -e (it splits on spaces, honouring quotes). */
function quoteArg(value: string): string {
  return /^[\w./:@=-]+$/.test(value) ? value : `"${value.replace(/(["\\])/g, "\\$1")}"`;
}

/**
 * What rsync runs instead of ssh: `bridge.mjs [options] host command…`. It signs in with
 * PortBee's SSH library (password, key and passphrase as for SFTP), refuses any server key but
 * the trusted one, runs the command and passes its input, output and exit code through.
 */
const BRIDGE = `import ssh2 from "__SSH2__";
import { createHash } from "node:crypto";
const cfg = JSON.parse(Buffer.from(process.env.PORTBEE_RSYNC_SSH || "", "base64").toString("utf8"));
const args = process.argv.slice(2);
let i = 0;
while (i < args.length && args[i].startsWith("-")) i += ["-l", "-p", "-o", "-i"].includes(args[i]) ? 2 : 1;
const command = args.slice(i + 1).join(" ");
const fail = (text) => { process.stderr.write("PORTBEE: " + text + "\\n"); process.exit(255); };
const friendly = (err) => {
  const m = String(err && err.message || err);
  if (/authentication/i.test(m)) return "The server refused the login.";
  if (/ECONNREFUSED/.test(m)) return "Nothing answered on that port.";
  if (/ENOTFOUND|EAI_AGAIN/.test(m)) return "That server name could not be found (DNS).";
  if (/Timed out|ETIMEDOUT|EHOSTUNREACH/i.test(m)) return "The server did not answer in time.";
  if (/host key|Handshake failed/i.test(m)) return "The storage server's key changed. Nothing was sent. If the server was really replaced, test it again and trust the new key.";
  return m;
};
const conn = new ssh2.Client();
conn.on("ready", () => {
  conn.exec(command, (err, stream) => {
    if (err) fail(friendly(err));
    let code = 0;
    process.stdin.pipe(stream);
    stream.pipe(process.stdout, { end: false });
    stream.stderr.pipe(process.stderr, { end: false });
    stream.on("exit", (exit) => { code = typeof exit === "number" ? exit : 1; });
    stream.on("close", () => { conn.end(); process.stdout.write("", () => process.exit(code)); });
  });
});
conn.on("error", (err) => fail(friendly(err)));
conn.connect({
  host: cfg.host,
  port: cfg.port,
  username: cfg.username,
  readyTimeout: 30000,
  keepaliveInterval: 15000,
  hostVerifier: (key) => !cfg.hostKey || "SHA256:" + createHash("sha256").update(key).digest("base64").replace(/=+$/, "") === cfg.hostKey,
  ...(cfg.privateKey ? { privateKey: cfg.privateKey, passphrase: cfg.passphrase || undefined } : { password: cfg.password || "" }),
});
`;
