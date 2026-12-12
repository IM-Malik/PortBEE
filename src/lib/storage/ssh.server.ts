import path from "node:path";
import { Client, type ConnectConfig, type SFTPWrapper } from "ssh2";
import { fingerprintOf, friendly } from "../backups/remote.server.ts";
import { checkKey, checkPrefix, type Backend } from "./backend.server.ts";

export type SshOptions = {
  protocol: "sftp" | "scp";
  host: string;
  port: number;
  username: string;
  password: string | null;
  privateKey: string | null;
  passphrase: string | null;
  /** Full path of the storage folder on the server. */
  folder: string;
  /** The trusted host key. null: accept any and report it (the Test button). */
  hostKey: string | null;
};

const quote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;

/**
 * Storage on an SSH server. SFTP does everything over its own channel. SCP only copies files, so
 * listing and deleting run small shell commands (find, rm, mkdir, rmdir): the account needs a
 * normal shell, which servers that offer SCP usually give.
 */
export class SshBackend implements Backend {
  private conn: Client | null = null;
  private sftp: SFTPWrapper | null = null;
  /** The key the server showed, for the Test button. */
  seenKey: string | null = null;
  /** The same key as the server sent it (rsync over SSH pins its own connection to it). */
  seenKeyBlob: Buffer | null = null;
  private readonly options: SshOptions;

  constructor(options: SshOptions) {
    this.options = options;
  }

  private full(key: string) {
    return path.posix.join(this.options.folder, checkKey(key));
  }

  async open(): Promise<void> {
    if (this.conn) return;
    const { options } = this;
    const conn = new Client();
    const config: ConnectConfig = {
      host: options.host,
      port: options.port,
      username: options.username,
      // Servers on closed networks are often slow to answer the first time (sshd looking up the
      // caller's name in a DNS it can't reach), so allow as long as the other storages do.
      readyTimeout: 30_000,
      // Notice a connection a firewall or the server dropped quietly, instead of waiting on it.
      keepaliveInterval: 15_000,
      keepaliveCountMax: 3,
      hostVerifier: (key: Buffer) => {
        this.seenKey = fingerprintOf(key);
        this.seenKeyBlob = key;
        return options.hostKey === null || this.seenKey === options.hostKey;
      },
      ...(options.privateKey
        ? { privateKey: options.privateKey, passphrase: options.passphrase ?? undefined }
        : { password: options.password ?? "" }),
    };
    await new Promise<void>((resolve, reject) => {
      conn.once("ready", () => resolve());
      conn.once("error", (err) => reject(err));
      conn.connect(config);
    }).catch((err: unknown) => {
      conn.end();
      if (options.hostKey && this.seenKey && this.seenKey !== options.hostKey) {
        throw new Error(
          `The storage server's key changed (now ${this.seenKey}). Nothing was sent. If the server was really replaced, test it again and trust the new key.`,
          { cause: err },
        );
      }
      throw new Error(friendly(err), { cause: err });
    });
    this.conn = conn;
    // A connection that ends (the server closed it, the network dropped) is forgotten, so the
    // next use opens a fresh one instead of failing on the dead one.
    const forget = () => {
      if (this.conn !== conn) return;
      this.conn = null;
      this.sftp = null;
    };
    conn.on("close", forget);
    conn.on("end", forget);
    conn.on("error", forget);
  }

  private async channel(): Promise<SFTPWrapper> {
    if (this.sftp) return this.sftp;
    await this.open();
    this.sftp = await new Promise<SFTPWrapper>((resolve, reject) =>
      this.conn!.sftp((err, sftp) => (err ? reject(err) : resolve(sftp))),
    );
    return this.sftp;
  }

  /** Runs one command; resolves with its output and exit code. */
  private async exec(
    command: string,
    input?: Buffer,
  ): Promise<{ code: number; out: Buffer; err: string }> {
    await this.open();
    return new Promise((resolve, reject) => {
      this.conn!.exec(command, (error, stream) => {
        if (error) return reject(error);
        const out: Buffer[] = [];
        let err = "";
        stream.on("data", (chunk: Buffer) => out.push(chunk));
        stream.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
        stream.on("close", (code: number | null) =>
          resolve({ code: code ?? 0, out: Buffer.concat(out), err }),
        );
        if (input) stream.end(input);
      });
    });
  }

  async put(key: string, data: Buffer): Promise<void> {
    const target = this.full(key);
    const dir = path.posix.dirname(target);
    if (this.options.protocol === "sftp") {
      const sftp = await this.channel();
      await mkdirs(sftp, dir);
      await new Promise<void>((resolve, reject) =>
        sftp.writeFile(target, data, { mode: 0o640 }, (err) => (err ? reject(err) : resolve())),
      );
      return;
    }
    const made = await this.exec(`mkdir -p ${quote(dir)}`);
    if (made.code !== 0)
      throw new Error(
        `Could not create ${dir} on the server: ${made.err.trim() || `exit ${made.code}`}`,
      );
    await this.scpSend(dir, path.posix.basename(target), data);
  }

  async get(key: string): Promise<Buffer | null> {
    const target = this.full(key);
    if (this.options.protocol === "sftp") {
      const sftp = await this.channel();
      return new Promise((resolve, reject) =>
        sftp.readFile(target, (err, data) => {
          if (!err) return resolve(data);
          if ((err as { code?: number }).code === 2) return resolve(null); // no such file
          reject(err);
        }),
      );
    }
    return this.scpFetch(target);
  }

  async list(prefix: string): Promise<string[]> {
    const start = path.posix.join(this.options.folder, checkPrefix(prefix));
    const base = this.options.folder.replace(/\/+$/, "");
    const relative = (full: string) => full.slice(base.length + 1);
    if (this.options.protocol === "sftp") {
      const sftp = await this.channel();
      const out: string[] = [];
      const walk = async (dir: string) => {
        const entries = await new Promise<{ filename: string; attrs: { mode: number } }[] | null>(
          (resolve, reject) =>
            sftp.readdir(dir, (err, list) => {
              if (!err) return resolve(list);
              if ((err as { code?: number }).code === 2) return resolve(null);
              reject(err);
            }),
        );
        for (const entry of entries ?? []) {
          if (entry.filename === "." || entry.filename === "..") continue;
          const full = path.posix.join(dir, entry.filename);
          // 0o040000: a folder.
          if ((entry.attrs.mode & 0o170000) === 0o040000) await walk(full);
          else out.push(relative(full));
        }
      };
      await walk(start);
      return out.sort();
    }
    const found = await this.exec(`find ${quote(start)} -type f`);
    if (found.code !== 0) {
      if (/No such file|not found/i.test(found.err)) return [];
      throw new Error(
        `Could not list ${start} on the server: ${found.err.trim() || `exit ${found.code}`}. SCP storage needs an account with a normal shell.`,
      );
    }
    return found.out
      .toString()
      .split("\n")
      .filter((line) => line.startsWith(`${base}/`))
      .map(relative)
      .sort();
  }

  async remove(key: string): Promise<void> {
    const target = this.full(key);
    // Folders left empty are removed, up to (not including) the storage folder.
    const parents: string[] = [];
    for (
      let dir = path.posix.dirname(target);
      dir.length > this.options.folder.replace(/\/+$/, "").length;
      dir = path.posix.dirname(dir)
    )
      parents.push(dir);
    if (this.options.protocol === "sftp") {
      const sftp = await this.channel();
      await new Promise<void>((resolve, reject) =>
        sftp.unlink(target, (err) =>
          !err || (err as { code?: number }).code === 2 ? resolve() : reject(err),
        ),
      );
      for (const dir of parents) {
        const gone = await new Promise<boolean>((resolve) =>
          sftp.rmdir(dir, (err) => resolve(!err)),
        );
        if (!gone) break;
      }
      return;
    }
    const removed = await this.exec(`rm -f ${quote(target)}`);
    if (removed.code !== 0)
      throw new Error(
        `Could not delete ${target}: ${removed.err.trim() || `exit ${removed.code}`}`,
      );
    for (const dir of parents) {
      if ((await this.exec(`rmdir ${quote(dir)}`)).code !== 0) break;
    }
  }

  /** `scp -t`: one file into a folder that exists. */
  private async scpSend(dir: string, name: string, data: Buffer): Promise<void> {
    await this.open();
    return new Promise((resolve, reject) => {
      this.conn!.exec(`scp -t ${quote(dir)}`, (err, stream) => {
        if (err) return reject(err);
        const steps: (() => void)[] = [
          () => stream.write(`C0640 ${data.length} ${name}\n`),
          () => {
            stream.write(data);
            stream.write(Buffer.from([0]));
          },
          () => stream.end(),
        ];
        let failed = false;
        let errorText = "";
        let collecting = false;
        // Each record is answered with a 0 byte (ok), or 1/2 and a message line.
        stream.on("data", (chunk: Buffer) => {
          for (const byte of chunk) {
            if (collecting) {
              if (byte === 10) {
                failed = true;
                stream.end();
                return reject(
                  new Error(`The server refused the file: ${errorText.trim() || "scp error"}`),
                );
              }
              errorText += String.fromCharCode(byte);
            } else if (byte === 0) steps.shift()?.();
            else if (byte === 1 || byte === 2) collecting = true;
          }
        });
        stream.stderr.on("data", (chunk: Buffer) => (errorText += chunk.toString()));
        stream.on("close", (code: number | null) => {
          if (failed) return;
          if (errorText) reject(new Error(`The server refused the file: ${errorText.trim()}`));
          else if (code) reject(new Error(`scp ended with code ${code}.`));
          else resolve();
        });
      });
    });
  }

  /** `scp -f`: the server sends one file. null when it does not exist. */
  private async scpFetch(file: string): Promise<Buffer | null> {
    await this.open();
    return new Promise((resolve, reject) => {
      this.conn!.exec(`scp -f ${quote(file)}`, (err, stream) => {
        if (err) return reject(err);
        let buffer = Buffer.alloc(0);
        let size: number | null = null;
        let done = false;
        let errorText = "";
        const finish = (value: Buffer | null, error?: Error) => {
          if (done) return;
          done = true;
          stream.end();
          if (error) reject(error);
          else resolve(value);
        };
        stream.stderr.on("data", (chunk: Buffer) => (errorText += chunk.toString()));
        stream.on("data", (chunk: Buffer) => {
          buffer = Buffer.concat([buffer, chunk]);
          for (;;) {
            if (size === null) {
              if (!buffer.length) return;
              // 1 or 2: a warning or error line, e.g. "No such file or directory".
              if (buffer[0] === 1 || buffer[0] === 2) {
                const end = buffer.indexOf(10);
                if (end < 0) return;
                const message = buffer.subarray(1, end).toString();
                return /No such file/i.test(message)
                  ? finish(null)
                  : finish(null, new Error(`The server could not send the file: ${message}`));
              }
              const end = buffer.indexOf(10);
              if (end < 0) return;
              const line = buffer.subarray(0, end).toString();
              buffer = buffer.subarray(end + 1);
              if (line.startsWith("T")) {
                stream.write(Buffer.from([0]));
                continue;
              }
              if (!line.startsWith("C"))
                return finish(null, new Error(`Unexpected answer from scp: ${line}`));
              size = Number(line.split(" ")[1]);
              stream.write(Buffer.from([0]));
              continue;
            }
            if (buffer.length < size + 1) return;
            const data = Buffer.from(buffer.subarray(0, size));
            stream.write(Buffer.from([0]));
            return finish(data);
          }
        });
        stream.on("close", () => {
          if (done) return;
          if (/No such file/i.test(errorText)) finish(null);
          else
            finish(
              null,
              new Error(
                `The server could not send the file: ${errorText.trim() || "scp ended early"}`,
              ),
            );
        });
        // Ready to receive.
        stream.write(Buffer.from([0]));
      });
    });
  }

  close() {
    this.sftp?.end();
    this.conn?.end();
    this.sftp = null;
    this.conn = null;
  }
}

async function mkdirs(sftp: SFTPWrapper, dir: string) {
  let current = "";
  for (const part of dir.split("/").filter(Boolean)) {
    current += `/${part}`;
    const exists = await new Promise<boolean>((resolve) =>
      sftp.stat(current, (err) => resolve(!err)),
    );
    if (!exists) {
      await new Promise<void>((resolve, reject) =>
        sftp.mkdir(current, (err) => {
          if (!err) return resolve();
          // Made meanwhile by another write: fine.
          sftp.stat(current, (again) =>
            again
              ? reject(new Error(`Could not create ${current} on the server: ${err.message}`))
              : resolve(),
          );
        }),
      );
    }
  }
}
