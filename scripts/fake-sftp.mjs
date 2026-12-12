#!/usr/bin/env node
/**
 * A pretend backup server with SFTP and SCP, for testing "copy backups to a server" and storage.
 *
 *   node scripts/fake-sftp.mjs [port] [folder]
 *
 * Login store / store-pass, or the private key in [folder]/../client_key (written at start).
 * Remote paths are kept under [folder] (default: a temporary folder). Prints its host key fingerprint.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ssh2 from "ssh2";

const { Server, utils } = ssh2;

/**
 * ssh2 now and then generates an ed25519 key it can't read back ("Malformed OpenSSH private key"),
 * which made the tests fail at random. Keep only a key that parses.
 */
function usableKeyPair() {
  for (;;) {
    const pair = utils.generateKeyPairSync("ed25519");
    if (
      !(utils.parseKey(pair.private) instanceof Error) &&
      !(utils.parseKey(pair.public) instanceof Error)
    )
      return pair;
  }
}
const { STATUS_CODE } = utils.sftp;

/**
 * @param {{ port?: number, root?: string }} [options]
 * @returns {Promise<{ close: () => void, root: string, fingerprint: string, clientKey: string }>}
 */
export async function startFakeSftp({ port = 2223, root } = {}) {
  const base = root ?? mkdtempSync(path.join(tmpdir(), "fake-sftp-"));
  mkdirSync(base, { recursive: true });
  const host = usableKeyPair();
  const client = usableKeyPair();
  const allowed = /** @type {any} */ (utils.parseKey(client.public));
  const hostParsed = /** @type {any} */ (utils.parseKey(host.private));
  const fingerprint = `SHA256:${createHash("sha256").update(hostParsed.getPublicSSH()).digest("base64").replace(/=+$/, "")}`;
  /** @param {string} remote */
  const local = (remote) => {
    const full = path.join(base, path.posix.normalize(`/${remote}`));
    if (!full.startsWith(base)) throw new Error("outside");
    return full;
  };

  const server = new Server({ hostKeys: [host.private] }, (conn) => {
    conn.on("authentication", (/** @type {any} */ ctx) => {
      if (ctx.username !== "store") return ctx.reject();
      if (ctx.method === "password" && ctx.password === "store-pass") return ctx.accept();
      if (
        ctx.method === "publickey" &&
        ctx.key.algo === allowed.type &&
        Buffer.compare(ctx.key.data, allowed.getPublicSSH()) === 0
      ) {
        if (!ctx.signature) return ctx.accept();
        return allowed.verify(ctx.blob, ctx.signature, ctx.hashAlgo) ? ctx.accept() : ctx.reject();
      }
      ctx.reject(["password", "publickey"]);
    });
    conn.on("ready", () => {
      conn.on("session", (accept) => {
        const session = accept();
        session.on("sftp", (acceptSftp) => serveSftp(acceptSftp(), local));
        session.on("exec", (acceptExec, _reject, info) =>
          serveExec(acceptExec(), info.command, local),
        );
      });
    });
    conn.on("error", () => undefined);
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(undefined)));
  return { close: () => server.close(), root: base, fingerprint, clientKey: client.private };
}

/** @param {any} sftp @param {(remote: string) => string} local */
function serveSftp(sftp, local) {
  /** @type {Map<number, { fd?: number, entries?: string[] | null, dir?: string }>} */
  const handles = new Map();
  let next = 1;
  const ok = (/** @type {number} */ id) => sftp.status(id, STATUS_CODE.OK);
  const attrsOf = (/** @type {import("node:fs").Stats} */ s) => ({
    mode: s.mode,
    uid: 0,
    gid: 0,
    size: s.size,
    atime: 0,
    mtime: 0,
  });
  const newHandle = (
    /** @type {{ fd?: number, entries?: string[] | null, dir?: string }} */ value,
  ) => {
    const handle = Buffer.alloc(4);
    handle.writeUInt32BE(next);
    handles.set(next++, value);
    return handle;
  };
  const get = (/** @type {Buffer} */ handle) => handles.get(handle.readUInt32BE(0));
  sftp.on("REALPATH", (/** @type {number} */ id, /** @type {string} */ p) =>
    sftp.name(id, [{ filename: path.posix.normalize(p || "/"), longname: "", attrs: {} }]),
  );
  const stat = (/** @type {number} */ id, /** @type {string} */ p) => {
    try {
      sftp.attrs(id, attrsOf(statSync(local(p))));
    } catch {
      sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
    }
  };
  sftp.on("STAT", stat);
  sftp.on("LSTAT", stat);
  sftp.on("MKDIR", (/** @type {number} */ id, /** @type {string} */ p) => {
    try {
      mkdirSync(local(p));
      ok(id);
    } catch {
      sftp.status(id, STATUS_CODE.FAILURE);
    }
  });
  sftp.on("RMDIR", (/** @type {number} */ id, /** @type {string} */ p) => {
    try {
      rmdirSync(local(p));
      ok(id);
    } catch {
      sftp.status(id, STATUS_CODE.FAILURE);
    }
  });
  sftp.on(
    "OPEN",
    (/** @type {number} */ id, /** @type {string} */ p, /** @type {number} */ flags) => {
      try {
        const mode = utils.sftp.flagsToString(flags) ?? "r";
        sftp.handle(
          id,
          newHandle({
            fd: openSync(local(p), mode.startsWith("r") && !mode.includes("+") ? "r" : "w"),
          }),
        );
      } catch {
        sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
      }
    },
  );
  sftp.on(
    "WRITE",
    (
      /** @type {number} */ id,
      /** @type {Buffer} */ handle,
      /** @type {number} */ offset,
      /** @type {Buffer} */ data,
    ) => {
      const fd = get(handle)?.fd;
      if (fd === undefined) return sftp.status(id, STATUS_CODE.FAILURE);
      writeSync(fd, data, 0, data.length, offset);
      ok(id);
    },
  );
  sftp.on(
    "READ",
    (
      /** @type {number} */ id,
      /** @type {Buffer} */ handle,
      /** @type {number} */ offset,
      /** @type {number} */ length,
    ) => {
      const fd = get(handle)?.fd;
      if (fd === undefined) return sftp.status(id, STATUS_CODE.FAILURE);
      const buffer = Buffer.alloc(length);
      const read = readSync(fd, buffer, 0, length, offset);
      if (read === 0) return sftp.status(id, STATUS_CODE.EOF);
      sftp.data(id, buffer.subarray(0, read));
    },
  );
  sftp.on("FSTAT", (/** @type {number} */ id, /** @type {Buffer} */ handle) => {
    const fd = get(handle)?.fd;
    if (fd === undefined) return sftp.status(id, STATUS_CODE.FAILURE);
    sftp.attrs(id, attrsOf(fstatSync(fd)));
  });
  sftp.on("FSETSTAT", (/** @type {number} */ id) => ok(id));
  sftp.on("SETSTAT", (/** @type {number} */ id) => ok(id));
  sftp.on("OPENDIR", (/** @type {number} */ id, /** @type {string} */ p) => {
    try {
      const dir = local(p);
      sftp.handle(id, newHandle({ entries: readdirSync(dir), dir }));
    } catch {
      sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
    }
  });
  sftp.on("READDIR", (/** @type {number} */ id, /** @type {Buffer} */ handle) => {
    const entry = get(handle);
    if (!entry?.entries) return sftp.status(id, STATUS_CODE.EOF);
    const names = entry.entries.map((filename) => ({
      filename,
      longname: filename,
      attrs: attrsOf(statSync(path.join(entry.dir ?? "", filename))),
    }));
    entry.entries = null;
    sftp.name(id, names);
  });
  sftp.on("CLOSE", (/** @type {number} */ id, /** @type {Buffer} */ handle) => {
    const key = handle.readUInt32BE(0);
    const fd = handles.get(key)?.fd;
    if (fd !== undefined) closeSync(fd);
    handles.delete(key);
    ok(id);
  });
  sftp.on("REMOVE", (/** @type {number} */ id, /** @type {string} */ p) => {
    try {
      rmSync(local(p));
      ok(id);
    } catch {
      sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
    }
  });
}

/** A path argument as the client quotes it: 'like this'. */
const unquote = (/** @type {string} */ text) =>
  text
    .trim()
    .replace(/^'(.*)'$/s, "$1")
    .replace(/'\\''/g, "'");

/**
 * The commands SCP storage runs: `scp -t` (receive), `scp -f` (send), and mkdir -p, find -type f,
 * rm -f and rmdir. @param {any} stream @param {string} command @param {(remote: string) => string} local
 */
function serveExec(stream, command, local) {
  const done = (/** @type {number} */ code, /** @type {string} */ err = "") => {
    if (err) stream.stderr.write(err);
    stream.exit(code);
    stream.end();
  };
  let match;
  // rsync over SSH: run the real rsync, as a real server would. Paths are the server's own,
  // so tests point the storage folder at a real folder.
  if (/^rsync (--server |--version$)/.test(command)) {
    const child = spawn("sh", ["-c", command], { stdio: ["pipe", "pipe", "pipe"] });
    stream.pipe(child.stdin);
    child.stdout.pipe(stream, { end: false });
    child.stderr.on("data", (/** @type {Buffer} */ chunk) => stream.stderr.write(chunk));
    child.on("error", (/** @type {Error} */ error) => done(127, `${error.message}\n`));
    child.on("close", (/** @type {number | null} */ code) => done(code ?? 1));
    return;
  }
  if ((match = command.match(/^mkdir -p (.+)$/))) {
    mkdirSync(local(unquote(match[1])), { recursive: true });
    return done(0);
  }
  if ((match = command.match(/^rm -f (.+)$/))) {
    rmSync(local(unquote(match[1])), { force: true });
    return done(0);
  }
  if ((match = command.match(/^rmdir (.+)$/))) {
    try {
      rmdirSync(local(unquote(match[1])));
      return done(0);
    } catch {
      return done(1, "rmdir: failed\n");
    }
  }
  if ((match = command.match(/^find (.+) -type f$/))) {
    const start = unquote(match[1]);
    if (!existsSync(local(start))) return done(1, `find: '${start}': No such file or directory\n`);
    /** @type {string[]} */
    const out = [];
    const walk = (/** @type {string} */ remote) => {
      for (const name of readdirSync(local(remote))) {
        const child = path.posix.join(remote, name);
        if (statSync(local(child)).isDirectory()) walk(child);
        else out.push(child);
      }
    };
    walk(start);
    stream.write(out.map((line) => `${line}\n`).join(""));
    return done(0);
  }
  if ((match = command.match(/^scp -f (.+)$/))) {
    const file = unquote(match[1]);
    let sent = false;
    stream.on("data", (/** @type {Buffer} */ chunk) => {
      if (chunk[0] !== 0) return;
      if (!sent) {
        sent = true;
        if (!existsSync(local(file))) {
          stream.write(
            Buffer.concat([
              Buffer.from([1]),
              Buffer.from(`scp: ${file}: No such file or directory\n`),
            ]),
          );
          return done(1);
        }
        const data = readFileSync(local(file));
        stream.write(`C0640 ${data.length} ${path.posix.basename(file)}\n`);
        stream.once("data", () => {
          stream.write(Buffer.concat([data, Buffer.from([0])]));
          stream.once("data", () => done(0));
        });
      }
    });
    return;
  }
  if (/^scp (?:-\w+ )*-t /.test(command)) return serveScp(stream, command, local);
  done(127, `unsupported: ${command}\n`);
}

/** The receiving side of `scp [-r] -t <dir>`. @param {any} stream @param {string} command @param {(remote: string) => string} local */
function serveScp(stream, command, local) {
  const match = command.match(/^scp (?:-\w+ )*-t (.*)$/);
  const dirs = [unquote(match?.[1] ?? "/")];
  let buffer = Buffer.alloc(0);
  /** @type {{ path: string, size: number } | null} */
  let file = null;
  stream.write(Buffer.from([0]));
  stream.on("data", (/** @type {Buffer} */ chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (file) {
        if (buffer.length < file.size + 1) return;
        writeFileSync(local(file.path), buffer.subarray(0, file.size));
        buffer = buffer.subarray(file.size + 1);
        file = null;
        stream.write(Buffer.from([0]));
        continue;
      }
      const end = buffer.indexOf(10);
      if (end < 0) return;
      const line = buffer.subarray(0, end).toString();
      buffer = buffer.subarray(end + 1);
      const here = dirs[dirs.length - 1];
      if (line.startsWith("D")) {
        const name = line.split(" ").slice(2).join(" ");
        const next = path.posix.join(here, name);
        if (!existsSync(local(next))) mkdirSync(local(next), { recursive: true });
        dirs.push(next);
      } else if (line.startsWith("C")) {
        const [, size, ...rest] = line.split(" ");
        file = { path: path.posix.join(here, rest.join(" ")), size: Number(size) };
      } else if (line === "E") {
        dirs.pop();
      }
      stream.write(Buffer.from([0]));
    }
  });
  stream.on("end", () => {
    stream.exit(0);
    stream.end();
  });
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop() ?? "")) {
  const port = Number(process.argv[2] ?? 2223);
  const server = await startFakeSftp({ port, root: process.argv[3] });
  const keyFile = path.join(path.dirname(server.root), "client_key");
  writeFileSync(keyFile, server.clientKey, { mode: 0o600 });
  console.log(`Fake SFTP/SCP server on 127.0.0.1:${port}, files in ${server.root}`);
  console.log(`Host key ${server.fingerprint}`);
  console.log(`Login store / store-pass, or the key in ${keyFile}`);
}
