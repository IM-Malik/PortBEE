import { createHash } from "node:crypto";
import { readStore, updateStore } from "./settings.server.ts";

/**
 * "Copy to a server" used to live in Config Backups → Backup settings, with its own SFTP/SCP
 * connection, beside Settings → Data storage. Two places sending backups elsewhere could
 * disagree, so Data storage is now the only one. What is left here: the SSH key fingerprint
 * and error wording that Data storage's SSH connection shares, and the one-time move of an old
 * "Copy to a server" setup into Data storage.
 */

export function fingerprintOf(key: Buffer): string {
  return `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;
}

export function friendly(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/All configured authentication methods failed|authentication/i.test(message))
    return "The server refused the login.";
  if (/ECONNREFUSED/.test(message)) return "Nothing answered on that port.";
  if (/ENOTFOUND|EAI_AGAIN/.test(message)) return "That server name could not be found (DNS).";
  if (/Timed out|ETIMEDOUT|EHOSTUNREACH/i.test(message))
    return "The server did not answer in time.";
  if (/Cannot parse privateKey|Encrypted private OpenSSH key|bad passphrase/i.test(message))
    return "The private key could not be read (check the key and its passphrase).";
  return message;
}

/** The old "Copy to a server" settings, as saved in data/backup-settings.json. Secrets are sealed. */
type OldRemote = {
  enabled?: boolean;
  protocol?: "sftp" | "scp";
  host?: string;
  port?: number;
  username?: string;
  auth?: "password" | "key";
  folder?: string;
  hostKey?: string | null;
  password?: string | null;
  key?: string | null;
  passphrase?: string | null;
};

export type MoveResult =
  | { moved: false; why: "nothing" }
  /** The server is now one of the storages; backups go to it if copying was on and they went nowhere yet. */
  | { moved: true; host: string; backupsOn: boolean };

let moving: Promise<MoveResult> | null = null;

/**
 * Moves an old "Copy to a server" setup into Settings → Data storage, once, as a storage of its
 * own. Storages already there, and where data is kept, are never changed (unless backups were
 * kept on this server only and copying was on: then they get a copy there, as before). The old settings are put aside in the same file (as
 * `remoteMoved`), not deleted.
 */
export function moveRemoteCopyToStorage(): Promise<MoveResult> {
  moving ??= (async (): Promise<MoveResult> => {
    const store = await readStore();
    const old = (store.remote ?? null) as OldRemote | null;
    if (!old || !old.host?.trim()) {
      if (old) await updateStore((latest) => ({ ...withoutRemote(latest) }));
      return { moved: false, why: "nothing" };
    }
    const host = old.host.trim();
    const settings = await import("../storage/settings.server.ts");
    const { DEFAULT_TARGET } = await import("../storage/types.ts");
    // Filled in by the update below: whether backups now go there.
    let backupsOn = false as boolean;
    await settings.updateStored((current) => {
      const places = current.places ?? [];
      const trusted = Boolean(old.hostKey);
      const id = "s-moved-copy";
      if (places.some((place) => place.id === id)) return current;
      // Backups are only pointed at it when they weren't going anywhere yet.
      backupsOn = Boolean(
        old.enabled &&
        trusted &&
        (current.backups ?? "local") === "local" &&
        !current.pull?.backups,
      );
      const secrets = Object.fromEntries(
        [
          ["password", old.password],
          ["privateKey", old.key],
          ["passphrase", old.passphrase],
        ].filter(
          (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "",
        ),
      );
      return {
        ...current,
        places: [
          ...places,
          {
            id,
            target: {
              ...DEFAULT_TARGET,
              kind: old.protocol === "scp" ? "scp" : "sftp",
              label: "Moved from Copy to a server",
              host,
              port: Number.isInteger(old.port) ? (old.port as number) : 22,
              username: old.username ?? "",
              auth: old.auth === "key" ? "key" : "password",
              folder: old.folder?.trim() || "/",
              hostKey: old.hostKey ?? null,
            },
            secrets,
            // It passed its test when its key was trusted; the same check (key pinned) applies here.
            verified: trusted,
          },
        ],
        ...(backupsOn ? { backups: "both" as const, backupsPlace: id } : {}),
      };
    });
    await updateStore((latest) => ({
      ...withoutRemote(latest),
      remoteMoved: { ...old, movedAt: new Date().toISOString() },
    }));
    console.log(
      `[backups] "Copy to a server" (${host}) moved to Settings → Data storage as a storage of its own${backupsOn ? "; backups are kept on this server and there" : ""}.`,
    );
    return { moved: true, host, backupsOn };
  })().finally(() => {
    moving = null;
  });
  return moving;
}

function withoutRemote<T extends { remote?: unknown }>(store: T): Omit<T, "remote"> {
  const { remote: _remote, ...rest } = store;
  return rest;
}
