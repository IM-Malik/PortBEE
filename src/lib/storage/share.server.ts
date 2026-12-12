import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { checkKey, checkPrefix, type Backend } from "./backend.server.ts";

/**
 * Storage on a Windows file share (SMB), through the operating system: it does SMB signing,
 * encryption and Kerberos the way the file server expects.
 *
 * On Windows the folder is a UNC path (\\fileserver\share\folder). With an account given, the
 * share is first connected with it (net use); otherwise PortBee uses the account it runs as.
 * Elsewhere, mount the share first (for example an /etc/fstab line with cifs) and give the folder
 * it is mounted on.
 */
export type ShareOptions = {
  /** \\fileserver\share\folder, or a mounted folder. */
  sharePath: string;
  /** DOMAIN\user, Windows only. */
  user: string;
  password: string | null;
  /** Run before first use: mount the share (Linux), or check its fstab mount is there. */
  prepare?: () => Promise<void>;
};

const windows = process.platform === "win32";

/** \\server\share from \\server\share\any\folder. */
export function shareRoot(sharePath: string): string | null {
  const match = sharePath.match(/^\\\\([^\\/]+)[\\/]([^\\/]+)/);
  return match ? `\\\\${match[1]}\\${match[2]}` : null;
}

export class ShareBackend implements Backend {
  private readonly options: ShareOptions;
  private readonly root: string;
  private connected = false;
  private prepared = false;

  constructor(options: ShareOptions) {
    this.options = options;
    const given = options.sharePath.trim();
    if (!given) throw new Error("Enter the share's folder.");
    if (!windows && /^\\\\/.test(given)) {
      throw new Error(
        `PortBee runs on ${process.platform === "darwin" ? "macOS" : "Linux"} here, which can't open ${given} by itself. Mount the share first (for example with an /etc/fstab line of type cifs) and enter the folder it is mounted on, like /mnt/backups.`,
      );
    }
    if (!windows && !given.startsWith("/"))
      throw new Error(
        "Enter the full path of the folder the share is mounted on, like /mnt/backups.",
      );
    this.root = given.replace(/[\\/]+$/, "");
  }

  /** Windows with an account: connect the share with it once (net use). */
  private async connect(): Promise<void> {
    if (!this.prepared && this.options.prepare) {
      await this.options.prepare();
      this.prepared = true;
    }
    if (this.connected || !windows || !this.options.user.trim()) return;
    const root = shareRoot(this.root);
    if (!root)
      throw new Error(
        "A share with an account must be a UNC path, like \\\\fileserver\\backups\\portbee.",
      );
    await new Promise<void>((resolve, reject) =>
      execFile(
        "net",
        [
          "use",
          root,
          this.options.password ?? "",
          `/user:${this.options.user.trim()}`,
          "/persistent:no",
        ],
        { windowsHide: true, timeout: 30_000 },
        (err, _out, stderr) => {
          const text = `${stderr ?? ""}`.trim();
          // 1219: already connected (with these or other credentials): use that connection.
          if (!err || /1219/.test(text)) return resolve();
          if (/1326|logon failure/i.test(text))
            return reject(new Error("The file server refused the account or password."));
          if (/53|network path was not found/i.test(text))
            return reject(new Error(`The file server for ${root} could not be found.`));
          if (/67|network name cannot be found/i.test(text))
            return reject(new Error(`There is no share ${root}.`));
          reject(new Error(`Could not connect to ${root}: ${text || err.message}`));
        },
      ),
    );
    this.connected = true;
  }

  /** Permission errors say who PortBee runs as, which is what usually needs fixing. */
  private async friendly<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (!windows && (code === "EACCES" || code === "EPERM" || code === "EROFS")) {
        const uid = process.getuid?.();
        throw new Error(
          code === "EROFS"
            ? `${this.root} is read-only. Mount the share with write access.`
            : `PortBee (user id ${uid}) isn't allowed to write in ${this.root}. Mount the share with uid=${uid},gid=${process.getgid?.()} in its options, or give that user write rights on the share.`,
          { cause: err },
        );
      }
      throw err;
    }
  }

  private full(key: string) {
    return path.join(this.root, ...checkKey(key).split("/"));
  }

  async put(key: string, data: Buffer): Promise<void> {
    await this.connect();
    return this.friendly(async () => {
      const file = this.full(key);
      await mkdir(path.dirname(file), { recursive: true });
      // Written beside it and renamed, so a reader never sees half a file.
      const temp = `${file}.${process.pid}.tmp`;
      await writeFile(temp, data);
      await rename(temp, file);
    });
  }

  async get(key: string): Promise<Buffer | null> {
    await this.connect();
    return this.friendly(async () => {
      try {
        return await readFile(this.full(key));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw err;
      }
    });
  }

  async list(prefix: string): Promise<string[]> {
    await this.connect();
    return this.friendly(async () => {
      const out: string[] = [];
      const start = checkPrefix(prefix);
      const walk = async (rel: string) => {
        let entries: import("node:fs").Dirent[];
        try {
          entries = await readdir(path.join(this.root, ...rel.split("/").filter(Boolean)), {
            withFileTypes: true,
          });
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
          throw err;
        }
        for (const entry of entries) {
          const child = `${rel}${entry.name}`;
          if (entry.isDirectory()) await walk(`${child}/`);
          else if (!entry.name.endsWith(".tmp")) out.push(child);
        }
      };
      await walk(start);
      return out.sort();
    });
  }

  async remove(key: string): Promise<void> {
    await this.connect();
    return this.friendly(async () => {
      const file = this.full(key);
      await rm(file, { force: true });
      // Folders left empty go too, up to (not including) the storage folder.
      for (let dir = path.dirname(file); dir.length > this.root.length; dir = path.dirname(dir)) {
        try {
          await rmdir(dir);
        } catch {
          break;
        }
      }
    });
  }

  close() {}
}
