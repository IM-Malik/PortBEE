import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { StorageMode, StorageStep, StorageTarget, StorageView, SyncState } from "./types";

const target = z.object({
  kind: z.enum(["sftp", "scp", "rsync", "rsyncd", "s3", "azure", "smb"]),
  label: z.string().max(80),
  host: z.string().max(255),
  port: z.number().int(),
  username: z.string().max(120),
  auth: z.enum(["password", "key"]),
  folder: z.string().max(400),
  hostKey: z.string().max(200).nullable(),
  endpoint: z.string().max(400),
  region: z.string().max(60),
  bucket: z.string().max(80),
  pathStyle: z.boolean(),
  accessKeyId: z.string().max(200),
  account: z.string().max(60),
  container: z.string().max(80),
  azureAuth: z.enum(["key", "sas"]),
  azureEndpoint: z.string().max(400),
  prefix: z.string().max(400),
  rsyncModule: z.string().max(80).default(""),
  sharePath: z.string().max(400),
  shareUser: z.string().max(200),
  shareHow: z.enum(["folder", "mount"]).default("folder"),
  shareSource: z.string().max(400).default(""),
  mountPoint: z.string().max(400).default("/srv/portbee-shares/backups"),
  mountType: z.enum(["cifs", "nfs"]).default("cifs"),
  smbVersion: z.string().max(10).default(""),
  mountOptions: z.string().max(400).default(""),
});
const secret = z.string().max(20_000).nullable().optional();
const secrets = z.object({
  password: secret,
  privateKey: secret,
  passphrase: secret,
  secretAccessKey: secret,
  accountKey: secret,
  sasToken: secret,
  sharePassword: secret,
});
const mode = z.enum(["local", "both", "remote"]);
const placeIdSchema = z.string().regex(/^s-[\w-]{1,40}$/);

/** Where the place is, for the audit log (never a secret). */
function where(t: StorageTarget): string {
  switch (t.kind) {
    case "sftp":
    case "scp":
      return `${t.kind.toUpperCase()} ${t.username}@${t.host}:${t.port}${t.folder}`;
    case "rsync":
      return `rsync over SSH ${t.username}@${t.host}:${t.port}${t.folder}`;
    case "rsyncd":
      return `rsync server ${t.username}@${t.host}:${t.port}/${t.rsyncModule}/${t.prefix}`;
    case "s3":
      return `S3 ${t.endpoint || "Amazon"} bucket ${t.bucket}/${t.prefix}`;
    case "azure":
      return `Azure ${t.account}/${t.container}/${t.prefix}`;
    case "smb":
      return t.shareHow === "mount" && process.platform !== "win32"
        ? `${t.mountType === "nfs" ? "NFS" : "share"} ${t.shareSource} mounted on ${t.mountPoint}, folder ${t.prefix || "/"}${t.shareUser && t.mountType === "cifs" ? ` as ${t.shareUser}` : ""}`
        : `share ${t.sharePath}`;
  }
}

export type StoragePage = StorageView & {
  /** The last error reading storage, when browsing from it. */
  readError: string | null;
  /** PortBee runs on Windows (a share can be a \\server\share path there). */
  windows: boolean;
  /** Leaving Remote: data still being brought back. */
  bringingBack: { backups: boolean; audit: boolean };
};

export const getStorage = createServerFn({ method: "GET" }).handler(
  async (): Promise<StoragePage> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("storage", "view");
    // An old "Copy to a server" setup (Config Backups) moves here, once: this is the one place now.
    const { moveRemoteCopyToStorage } = await import("../backups/remote.server");
    await moveRemoteCopyToStorage().catch((err: unknown) =>
      console.error("[storage] could not move Copy to a server here:", err),
    );
    const { loadStorage, readStored } = await import("./settings.server");
    const { readError } = await import("./files.server");
    const pull = (await readStored()).pull;
    return {
      ...(await loadStorage()),
      readError,
      windows: process.platform === "win32",
      bringingBack: { backups: Boolean(pull?.backups), audit: Boolean(pull?.audit) },
    };
  },
);

export const testStorageSettings = createServerFn({ method: "POST" })
  .validator(z.object({ target, secrets, placeId: placeIdSchema.nullable().optional() }))
  .handler(
    async ({ data }): Promise<{ steps: StorageStep[]; hostKey: string | null; ok: boolean }> => {
      const { requireArea } = await import("../gate/session.server");
      await requireArea("storage", "manage");
      const { requireFeature } = await import("../license/store.server");
      const { FEATURES } = await import("../edition");
      await requireFeature(FEATURES.storage, "Storage");
      const { testStorage } = await import("./settings.server");
      return testStorage(data.target, data.secrets, data.placeId ?? null);
    },
  );

export const saveStorageSettings = createServerFn({ method: "POST" })
  .validator(
    z.object({
      target,
      secrets,
      hostKey: z.string().max(200).nullable(),
      placeId: placeIdSchema.nullable(),
    }),
  )
  .handler(
    async ({ data }): Promise<{ view: StorageView; steps: StorageStep[]; placeId: string }> => {
      const { requireArea } = await import("../gate/session.server");
      await requireArea("storage", "manage");
      const { requireFeature } = await import("../license/store.server");
      const { FEATURES } = await import("../edition");
      await requireFeature(FEATURES.storage, "Storage");
      const { saveStorage } = await import("./settings.server");
      const saved = await saveStorage(data.target, data.secrets, data.hostKey, data.placeId);
      const place = saved.view.places.find((item) => item.id === saved.placeId);
      const { audit } = await import("../audit/log.server");
      if (place)
        await audit(
          "storage.settings",
          `${data.placeId ? "Changed" : "Added"} ${where(place.target)}: ${place.verified ? "test passed" : "test failed"}`,
        );
      return saved;
    },
  );

export const removeStorageSettings = createServerFn({ method: "POST" })
  .validator(z.object({ placeId: placeIdSchema }))
  .handler(async ({ data }): Promise<StorageView> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("storage", "manage");
    const { loadStorage, removeStorage } = await import("./settings.server");
    const gone = (await loadStorage()).places.find((item) => item.id === data.placeId);
    const view = await removeStorage(data.placeId);
    const { audit } = await import("../audit/log.server");
    if (gone) await audit("storage.settings", `Removed ${where(gone.target)}`);
    return view;
  });

const MODE_NAMES: Record<StorageMode, string> = {
  local: "Local only",
  both: "Local + Remote",
  remote: "Remote",
};

export const setStorageMode = createServerFn({ method: "POST" })
  .validator(
    z.object({
      what: z.enum(["backups", "audit"]),
      mode,
      placeId: placeIdSchema.nullable().optional(),
    }),
  )
  .handler(async ({ data }): Promise<StorageView> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("storage", "manage");
    const { loadStorage, setMode } = await import("./settings.server");
    const place =
      data.mode === "local"
        ? null
        : (await loadStorage()).places.find((item) => item.id === data.placeId);
    const view = await setMode(data.what, data.mode, data.placeId);
    // Recorded after it is set: with Remote, this entry is among the first to go to that storage.
    const { audit } = await import("../audit/log.server");
    await audit(
      "storage.mode",
      `${data.what === "backups" ? "Config Backups" : "Audit log"}: ${MODE_NAMES[data.mode]}${place ? `, on ${where(place.target)}` : ""}`,
    );
    return view;
  });

/** Stops waiting on storage to bring data back (it was deleted, or can't be reached). */
export const skipBringingBack = createServerFn({ method: "POST" })
  .validator(z.object({ what: z.enum(["backups", "audit"]) }))
  .handler(async ({ data }): Promise<StorageView> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("storage", "manage");
    const { skipBringingBack: skip } = await import("./settings.server");
    const view = await skip(data.what);
    const { audit } = await import("../audit/log.server");
    await audit(
      "storage.mode",
      `Stopped bringing the ${data.what === "backups" ? "config backups" : "audit log"} back from storage; anything not copied here yet was left on the storage`,
    );
    return view;
  });

/** Sync now: send what is waiting, and bring data back after leaving Remote. */
export const syncStorageNow = createServerFn({ method: "POST" }).handler(
  async (): Promise<SyncState> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("storage", "manage");
    const { sendNow } = await import("./sync.server");
    return sendNow();
  },
);

/**
 * Sync with existing mounts: mounts the network shares in /etc/fstab that aren't mounted now. Owner
 * only. Without a password it uses what needs none (PortBee running as root, or the share helper);
 * for what's left it says a root password is needed. The root password is used for this one sync
 * and never saved, logged or sent back, and is only taken over HTTPS (or from the server itself).
 */
export const syncShareMounts = createServerFn({ method: "POST" })
  .validator(z.object({ rootPassword: z.string().max(512).nullable() }))
  .handler(async ({ data }) => {
    const { requireOwner, privateConnection } = await import("../gate/session.server");
    await requireOwner("mount the shares in /etc/fstab");
    if (process.platform === "win32") throw new Error("This only works on Linux servers.");
    const withPassword = Boolean(data.rootPassword);
    if (withPassword && !(await privateConnection())) {
      throw new Error(
        "The root password is only taken over HTTPS (set it up in Settings → HTTPS), so it never crosses the network readable. Or run sudo mount -a on the server.",
      );
    }
    const { syncFstabMounts } = await import("./mount.server");
    const { audit } = await import("../audit/log.server");
    try {
      const result = await syncFstabMounts(data.rootPassword || null);
      if (result.wanted.length) {
        await audit(
          "storage.mounts",
          `synced /etc/fstab shares${withPassword ? " with the root password" : ""}: ${result.mounted.length ? `mounted ${result.mounted.join(", ")}` : "none mounted"}${result.left.length ? `; not mounted: ${result.left.map((entry) => entry.mountPoint).join(", ")}` : ""}`,
        );
      }
      return result;
    } catch (err) {
      await audit(
        "storage.mounts",
        `syncing /etc/fstab shares failed${withPassword ? " (root password given)" : ""}: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw err;
    }
  });

/** Network shares mounted on this server or set up in /etc/fstab (never their options: those can hold a password). */
export const findShareMounts = createServerFn({ method: "GET" }).handler(async () => {
  const { requireArea } = await import("../gate/session.server");
  await requireArea("storage", "manage");
  if (process.platform === "win32") return null;
  const { listMounts } = await import("./mount.server");
  return listMounts();
});
