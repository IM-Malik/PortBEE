/**
 * Storage: a place other than this server where PortBee keeps config backups and the audit log
 * (Pro and Enterprise). Shared with the browser, so it holds no secrets and no server code.
 */

export type StorageKind = "sftp" | "scp" | "rsync" | "rsyncd" | "s3" | "azure" | "smb";

export const STORAGE_KINDS: { id: StorageKind; name: string; detail: string }[] = [
  {
    id: "sftp",
    name: "SFTP server",
    detail: "Any server you can SSH into: Linux, a NAS, Windows with OpenSSH.",
  },
  {
    id: "scp",
    name: "SCP server",
    detail:
      "Like SFTP, for servers that only offer SCP. The account also needs a shell (to list and delete).",
  },
  // One "rsync" choice on the page; inside it, through the rsync service (rsyncd) or over SSH.
  {
    id: "rsync",
    name: "rsync",
    detail:
      "A NAS or server with rsync: through its rsync service (a module, port 873), or over SSH (a folder path, port 22). Needs rsync on this PortBee server.",
  },
  {
    id: "rsyncd",
    name: "rsync",
    detail:
      "A NAS or server with rsync: through its rsync service (a module, port 873), or over SSH (a folder path, port 22). Needs rsync on this PortBee server.",
  },
  {
    id: "s3",
    name: "S3 bucket",
    detail:
      "Amazon S3, or anything S3-compatible: MinIO, Wasabi, Backblaze B2, Cloudflare R2, Ceph…",
  },
  {
    id: "azure",
    name: "Azure Blob Storage (preview)",
    detail:
      "A container in an Azure storage account, with the account key or a SAS token. Preview: tested against Microsoft's Azure emulator, not yet on a real Azure account.",
  },
  {
    id: "smb",
    name: "Windows file share (SMB)",
    detail:
      "A shared folder, like \\\\fileserver\\backups (or an NFS export). On Linux, one already mounted here, or PortBee mounts it.",
  },
];

/** Where one kind of data is kept. */
export type StorageMode = "local" | "both" | "remote";

export const STORAGE_MODES: { id: StorageMode; name: string; detail: string }[] = [
  {
    id: "local",
    name: "Local only",
    detail: "Kept on this server only. Nothing is sent anywhere.",
  },
  {
    id: "both",
    name: "Local + Remote",
    detail: "Kept on this server, with a copy sent to a storage. Browsing stays on this server.",
  },
  {
    id: "remote",
    name: "Remote",
    detail:
      "Moved to a storage and removed from this server once sent. Browsing reads from the storage.",
  },
];

/** The settings the page sees. Secrets are only "saved or not". */
export type StorageTarget = {
  kind: StorageKind;
  /** A name for it, shown in lists ("NAS in the server room"). */
  label: string;

  // SFTP / SCP
  host: string;
  port: number;
  username: string;
  auth: "password" | "key";
  /** Full path on the server, e.g. /srv/portbee. */
  folder: string;
  /** The server's SSH key, pinned when it was trusted. A changed key is refused. */
  hostKey: string | null;

  // S3
  /** Empty for Amazon S3; otherwise the service's address, e.g. https://minio.corp.local:9000. */
  endpoint: string;
  region: string;
  bucket: string;
  /** Path-style addresses (https://host/bucket/key). Most S3-compatible services need this. */
  pathStyle: boolean;
  accessKeyId: string;

  // Azure
  account: string;
  container: string;
  azureAuth: "key" | "sas";
  /** Empty for the public Azure cloud; otherwise the blob address, e.g. for Azurite or a national cloud. */
  azureEndpoint: string;

  // S3 and Azure: a folder inside the bucket or container, e.g. portbee/. Empty for the top.
  prefix: string;

  // rsync server (NAS): the module to write to; `prefix` is a folder inside it.
  rsyncModule: string;

  // SMB
  /** \\fileserver\share\folder on Windows, or the folder a share is mounted on elsewhere. */
  sharePath: string;
  /** The account for the share (DOMAIN\user or user). On Windows, empty: the account PortBee runs as. */
  shareUser: string;
  /**
   * Linux: "folder" uses a folder the share is already mounted on (sharePath); "mount" has
   * PortBee mount it (shareSource on mountPoint, with the account above) and keep data in
   * `prefix` inside it.
   */
  shareHow: "folder" | "mount";
  /** //fileserver/backups, or nas:/volume1/backups for NFS. */
  shareSource: string;
  /** The folder on this server to mount it on, e.g. /srv/portbee-shares/backups. */
  mountPoint: string;
  /** cifs (Windows/Samba shares) or nfs. */
  mountType: "cifs" | "nfs";
  /** SMB version (3.1.1, 3.0, 2.1, 2.0, 1.0); empty lets the two sides agree. */
  smbVersion: string;
  /** More mount options, comma-separated (seal, sec=krb5 …). */
  mountOptions: string;
};

export type SecretName =
  | "password"
  | "privateKey"
  | "passphrase"
  | "secretAccessKey"
  | "accountKey"
  | "sasToken"
  | "sharePassword";

/** One saved storage, as the page sees it. Secrets are only "saved or not". */
export type StoragePlaceView = {
  id: string;
  target: StorageTarget;
  secrets: Record<SecretName, boolean>;
  /** Its settings passed the Test (read, write, list and delete all work). */
  verified: boolean;
};

export type StorageView = {
  /** Every saved storage. Config Backups and the audit log each use one of them (or none). */
  places: StoragePlaceView[];
  /** Which storage backups and the audit log use (kept while their data is brought back, too). */
  backupsPlace: string | null;
  auditPlace: string | null;
  /** The storage backups use, or the first one: for pages that only show one. null: none saved. */
  target: StorageTarget | null;
  secrets: Record<SecretName, boolean>;
  verified: boolean;
  backups: StorageMode;
  audit: StorageMode;
  /** The license allows writing to storage. Without it, nothing new goes there; what is there stays readable. */
  licensed: boolean;
  sync: SyncState;
};

export type SyncState = {
  /** The last time sending to storage ran, and how it went. */
  lastAt: string | null;
  lastOk: boolean | null;
  lastError: string | null;
  /** How much sent the last time. */
  sentBackups: number;
  sentAudit: number;
  /** Backup copies and audit entries waiting on this server to be sent. */
  pendingBackups: number;
  pendingAudit: number;
};

export const DEFAULT_TARGET: StorageTarget = {
  kind: "sftp",
  label: "",
  host: "",
  port: 22,
  username: "",
  auth: "password",
  folder: "/srv/portbee",
  hostKey: null,
  endpoint: "",
  region: "us-east-1",
  bucket: "",
  pathStyle: false,
  accessKeyId: "",
  account: "",
  container: "",
  azureAuth: "key",
  azureEndpoint: "",
  prefix: "portbee/",
  rsyncModule: "",
  sharePath: "",
  shareUser: "",
  shareHow: "folder",
  shareSource: "",
  mountPoint: "/srv/portbee-shares/backups",
  mountType: "cifs",
  smbVersion: "",
  mountOptions: "",
};

export type StorageStep = { ok: boolean; text: string };

/** A storage place in plain words, for pages that only show where things go. Never a secret. */
export function describePlace(t: StorageTarget): string {
  const folder = (value: string) => value.replace(/\/+$/, "") || "/";
  switch (t.kind) {
    case "sftp":
    case "scp":
      return `${t.kind.toUpperCase()} server ${t.host}:${folder(t.folder)}`;
    case "rsync":
      return `rsync over SSH, ${t.host}:${folder(t.folder)}`;
    case "rsyncd":
      return `rsync server ${t.host}, module ${t.rsyncModule}${t.prefix ? `/${t.prefix.replace(/\/+$/, "")}` : ""}`;
    case "s3":
      return `S3 bucket ${t.bucket}${t.prefix ? `/${t.prefix.replace(/\/+$/, "")}` : ""}${t.endpoint ? ` (${t.endpoint.replace(/^https?:\/\//, "")})` : ""}`;
    case "azure":
      return `Azure container ${t.account}/${t.container}${t.prefix ? `/${t.prefix.replace(/\/+$/, "")}` : ""}`;
    case "smb":
      return t.shareHow === "mount"
        ? `${t.mountType === "nfs" ? "NFS export" : "Windows share"} ${t.shareSource}`
        : `Windows share at ${t.sharePath}`;
  }
}
