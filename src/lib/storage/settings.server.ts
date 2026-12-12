import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { open, seal } from "../crypto/secret-box.server.ts";
import { probe, type Backend } from "./backend.server.ts";
import { AzureBackend } from "./azure.server.ts";
import { S3Backend } from "./s3.server.ts";
import {
  checkMountOptions,
  ensureFolderMounted,
  ensureMounted,
  sameSource,
} from "./mount.server.ts";
import { ShareBackend } from "./share.server.ts";
import { RsyncBackend } from "./rsync.server.ts";
import { SshBackend } from "./ssh.server.ts";
import {
  DEFAULT_TARGET,
  type SecretName,
  type StorageMode,
  type StoragePlaceView,
  type StorageStep,
  type StorageTarget,
  type StorageView,
  type SyncState,
} from "./types.ts";

/**
 * Storage settings, in data/storage.json: every saved storage (its place, its secrets encrypted,
 * whether it passed the test), which one config backups and the audit log each use and how
 * (Local only, Local + Remote, Remote), and how sending went.
 */
const file = () => path.join(process.cwd(), "data", "storage.json");

export type AuditCursor = { at: string; n: number } | null;
export type DataKind = "backups" | "audit";

export type StoredPlace = {
  id: string;
  target: StorageTarget;
  secrets?: Partial<Record<SecretName, string>>;
  verified?: boolean;
};

export type Stored = {
  places?: StoredPlace[];
  backups?: StorageMode;
  audit?: StorageMode;
  /** The storage each kind uses. Kept after going back to Local only while its data is brought back. */
  backupsPlace?: string | null;
  auditPlace?: string | null;
  sync?: Partial<SyncState>;
  /** The newest audit entry sent to storage: its time, and how many entries with exactly that time were sent. */
  auditCursor?: AuditCursor;
  /** Leaving Remote: the data is brought back to this server before its storage may change. */
  pull?: { backups?: boolean; audit?: boolean };
  /** Older versions kept a single storage here; read once into `places`. */
  target?: StorageTarget | null;
  secrets?: Partial<Record<SecretName, string>>;
  verified?: boolean;
};

const SECRET_NAMES: SecretName[] = [
  "password",
  "privateKey",
  "passphrase",
  "secretAccessKey",
  "accountKey",
  "sasToken",
  "sharePassword",
];

/** The single storage of older versions becomes the first of the list, used by both kinds. */
function normalize(stored: Stored): Stored {
  const { target, secrets, verified, ...rest } = stored;
  if (rest.places || !target) return { ...rest, places: rest.places ?? [] };
  const id = "s-main";
  return {
    ...rest,
    places: [{ id, target, secrets: secrets ?? {}, verified: Boolean(verified) }],
    backupsPlace: rest.backupsPlace ?? id,
    auditPlace: rest.auditPlace ?? id,
  };
}

export async function readStored(): Promise<Stored> {
  try {
    return normalize(JSON.parse(await readFile(file(), "utf8")) as Stored);
  } catch {
    return { places: [] };
  }
}

export async function writeStored(next: Stored): Promise<void> {
  await mkdir(path.dirname(file()), { recursive: true });
  const temp = `${file()}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(normalize(next), null, 2), { mode: 0o600 });
  await rename(temp, file());
}

/** Changes the stored settings in one step (reads the latest first). */
let queue: Promise<unknown> = Promise.resolve();
export function updateStored(
  change: (stored: Stored) => Stored | Promise<Stored>,
): Promise<Stored> {
  const run = queue.then(async () => {
    const next = normalize(await change(await readStored()));
    await writeStored(next);
    return next;
  });
  queue = run.catch(() => undefined);
  return run;
}

/** The storage a kind uses: the one chosen for it, or the only one when just one is saved. */
export function placeFor(stored: Stored, what: DataKind): StoredPlace | null {
  const places = stored.places ?? [];
  const chosen = what === "backups" ? stored.backupsPlace : stored.auditPlace;
  return (
    places.find((place) => place.id === chosen) ??
    (places.length === 1 && chosen === undefined ? places[0] : null)
  );
}

/** A kind's data lives only on its storage (Remote), or is still being brought back from it. */
const onlyThere = (stored: Stored, what: DataKind) =>
  (stored[what] ?? "local") === "remote" || Boolean(stored.pull?.[what]);

const EMPTY_SYNC: SyncState = {
  lastAt: null,
  lastOk: null,
  lastError: null,
  sentBackups: 0,
  sentAudit: 0,
  pendingBackups: 0,
  pendingAudit: 0,
};

/**
 * When the sender last ran. Kept in memory: a run that changed nothing doesn't rewrite storage.json
 * every 2 minutes just for the time (audit E-3).
 */
let lastRun: string | null = null;
export function noteSendRun(at: string) {
  lastRun = at;
}

export async function storageLicensed(): Promise<boolean> {
  const { hasFeature } = await import("../license/store.server.ts");
  const { FEATURES } = await import("../edition.ts");
  return hasFeature(FEATURES.storage);
}

function placeView(place: StoredPlace): StoragePlaceView {
  return {
    id: place.id,
    target: { ...DEFAULT_TARGET, ...place.target },
    secrets: Object.fromEntries(
      SECRET_NAMES.map((name) => [name, Boolean(place.secrets?.[name])]),
    ) as Record<SecretName, boolean>,
    verified: Boolean(place.verified),
  };
}

export async function loadStorage(): Promise<StorageView> {
  const stored = await readStored();
  const places = (stored.places ?? []).map(placeView);
  const backupsPlace = placeFor(stored, "backups")?.id ?? null;
  const auditPlace = placeFor(stored, "audit")?.id ?? null;
  const shown = places.find((place) => place.id === backupsPlace) ?? places[0] ?? null;
  return {
    places,
    backupsPlace,
    auditPlace,
    target: shown?.target ?? null,
    secrets:
      shown?.secrets ??
      (Object.fromEntries(SECRET_NAMES.map((name) => [name, false])) as Record<
        SecretName,
        boolean
      >),
    verified: Boolean(shown?.verified),
    backups: backupsPlace ? (stored.backups ?? "local") : "local",
    audit: auditPlace ? (stored.audit ?? "local") : "local",
    licensed: await storageLicensed(),
    sync: {
      ...EMPTY_SYNC,
      ...stored.sync,
      ...(lastRun && lastRun > (stored.sync?.lastAt ?? "") ? { lastAt: lastRun } : {}),
    },
  };
}

/** Where backups or the audit log are kept now. */
export async function modeOf(what: DataKind): Promise<StorageMode> {
  const stored = await readStored();
  if (!placeFor(stored, what)) return "local";
  return stored[what] ?? "local";
}

/** PortBee mounts the share itself (Linux, "Let PortBee mount it"). */
const mounts = (t: StorageTarget) =>
  t.kind === "smb" && process.platform !== "win32" && t.shareHow === "mount";

/** Where data goes on a share PortBee mounts: the folder inside it. */
const mountedFolder = (t: StorageTarget) =>
  path.posix.join(t.mountPoint, t.prefix || ".").replace(/(.)\/+$/, "$1");

const mountOptions = (t: StorageTarget, password: string | null) => ({
  type: t.mountType,
  source: t.shareSource,
  mountPoint: t.mountPoint,
  user: t.mountType === "cifs" ? t.shareUser : "",
  password,
  version: t.mountType === "cifs" ? t.smbVersion : "",
  extra: t.mountOptions,
});

/** The two places are the same when the data on one is the data on the other. */
export function samePlace(a: StorageTarget, b: StorageTarget): boolean {
  if (a.kind !== b.kind) return false;
  const norm = (text: string) =>
    text
      .trim()
      .replace(/[\\/]+$/, "")
      .toLowerCase();
  switch (a.kind) {
    case "sftp":
    case "scp":
    case "rsync":
      return (
        norm(a.host) === norm(b.host) && a.port === b.port && norm(a.folder) === norm(b.folder)
      );
    case "rsyncd":
      return (
        norm(a.host) === norm(b.host) &&
        a.port === b.port &&
        norm(a.rsyncModule) === norm(b.rsyncModule) &&
        norm(a.prefix) === norm(b.prefix)
      );
    case "s3":
      return (
        norm(a.endpoint) === norm(b.endpoint) &&
        norm(a.bucket) === norm(b.bucket) &&
        norm(a.prefix) === norm(b.prefix)
      );
    case "azure":
      return (
        norm(a.account) === norm(b.account) &&
        norm(a.container) === norm(b.container) &&
        norm(a.prefix) === norm(b.prefix) &&
        norm(a.azureEndpoint) === norm(b.azureEndpoint)
      );
    case "smb":
      if (mounts(a) !== mounts(b)) return false;
      return mounts(a)
        ? sameSource(a.shareSource, b.shareSource) && norm(a.prefix) === norm(b.prefix)
        : norm(a.sharePath) === norm(b.sharePath);
  }
}

/** Checks and tidies what was typed. Throws with a plain message. */
export function cleanTarget(input: StorageTarget): StorageTarget {
  const t: StorageTarget = { ...DEFAULT_TARGET, ...input, label: input.label.trim().slice(0, 60) };
  const prefix = (value: string) => {
    const p = value.trim().replace(/^\/+/, "").replace(/\/+$/, "");
    if (/(^|\/)\.\.?(\/|$)/.test(p))
      throw new Error("The folder in the bucket or container can't contain . or .. parts.");
    return p ? `${p}/` : "";
  };
  switch (t.kind) {
    case "rsyncd": {
      t.host = t.host.trim();
      t.username = t.username.trim();
      t.rsyncModule = t.rsyncModule.trim();
      t.prefix = prefix(t.prefix);
      if (!t.host || /\s/.test(t.host)) throw new Error("Enter the server's name or address.");
      if (!Number.isInteger(t.port) || t.port < 1 || t.port > 65535)
        throw new Error("The port must be between 1 and 65535 (rsync servers use 873).");
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(t.rsyncModule))
        throw new Error(
          "Enter the rsync module's name (letters, digits, dots, dashes, underscores).",
        );
      if (!t.username) throw new Error("Enter the rsync username.");
      checkNameAndHost(t.username, t.host);
      break;
    }
    case "sftp":
    case "scp":
    case "rsync": {
      t.host = t.host.trim();
      t.username = t.username.trim();
      t.folder = t.folder.trim().replace(/\/+$/, "");
      if (!t.host || /\s/.test(t.host)) throw new Error("Enter the server's name or address.");
      if (!Number.isInteger(t.port) || t.port < 1 || t.port > 65535)
        throw new Error("The port must be between 1 and 65535.");
      if (!t.username) throw new Error("Enter the username on that server.");
      checkNameAndHost(t.username, t.host);
      if (!t.folder.startsWith("/") || t.folder === "")
        throw new Error("The folder must be a full path, like /srv/portbee.");
      if (/(^|\/)\.\.(\/|$)/.test(t.folder)) throw new Error("The folder can't contain ..");
      break;
    }
    case "s3": {
      t.endpoint = t.endpoint.trim().replace(/\/+$/, "");
      t.region = t.region.trim() || "us-east-1";
      t.bucket = t.bucket.trim();
      t.accessKeyId = t.accessKeyId.trim();
      t.prefix = prefix(t.prefix);
      if (t.endpoint && !/^https?:\/\/[^\s/]+/i.test(t.endpoint))
        throw new Error("The address must start with https:// (or http:// on a trusted network).");
      if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(t.bucket))
        throw new Error("Enter the bucket name (lower-case letters, digits, dots and dashes).");
      if (!t.accessKeyId) throw new Error("Enter the access key ID.");
      break;
    }
    case "azure": {
      t.account = t.account.trim().toLowerCase();
      t.container = t.container.trim().toLowerCase();
      t.azureEndpoint = t.azureEndpoint.trim().replace(/\/+$/, "");
      t.prefix = prefix(t.prefix);
      if (!/^[a-z0-9]{3,24}$/.test(t.account))
        throw new Error("Enter the storage account name (3 to 24 lower-case letters and digits).");
      if (!/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){2,62}$/.test(t.container))
        throw new Error(
          "Enter the container name (3 to 63 lower-case letters, digits and dashes).",
        );
      if (t.azureEndpoint && !/^https?:\/\/[^\s]+/i.test(t.azureEndpoint))
        throw new Error("The blob address must start with https://.");
      break;
    }
    case "smb": {
      t.sharePath = t.sharePath.trim();
      t.shareUser = t.shareUser.trim();
      t.shareSource = t.shareSource.trim();
      t.mountPoint = t.mountPoint.trim().replace(/(.)\/+$/, "$1");
      t.mountOptions = t.mountOptions.trim().replace(/\s+/g, "");
      if (mounts(t)) {
        if (t.mountType === "cifs")
          t.shareSource = t.shareSource.replace(/\\/g, "/").replace(/\/+$/, "");
        checkMountOptions(mountOptions(t, null));
        t.prefix = prefix(t.prefix);
        // The folder PortBee writes to, shown in lists and used to open it.
        t.sharePath = mountedFolder(t);
      } else if (!t.sharePath) {
        throw new Error(
          process.platform === "win32"
            ? "Enter the share's folder, like \\\\fileserver\\backups\\portbee."
            : "Enter the folder the share is mounted on, like /mnt/backups.",
        );
      }
      break;
    }
  }
  return t;
}

/** Opens the place. `hostKey` overrides the pinned one (null: accept any and report it). */
export function openBackend(
  target: StorageTarget,
  secret: (name: SecretName) => string | null,
  hostKey: string | null = target.hostKey,
): Backend {
  switch (target.kind) {
    case "sftp":
    case "scp":
      return new SshBackend({
        protocol: target.kind,
        host: target.host,
        port: target.port,
        username: target.username,
        password: target.auth === "password" ? secret("password") : null,
        privateKey: target.auth === "key" ? secret("privateKey") : null,
        passphrase: target.auth === "key" ? secret("passphrase") : null,
        folder: target.folder,
        hostKey,
      });
    case "rsync":
      return new RsyncBackend({
        mode: "ssh",
        host: target.host,
        port: target.port,
        username: target.username,
        password: target.auth === "password" ? secret("password") : null,
        privateKey: target.auth === "key" ? secret("privateKey") : null,
        passphrase: target.auth === "key" ? secret("passphrase") : null,
        folder: target.folder,
        hostKey,
      });
    case "rsyncd":
      return new RsyncBackend({
        mode: "daemon",
        host: target.host,
        port: target.port,
        username: target.username,
        password: secret("password"),
        module: target.rsyncModule,
        folder: target.prefix,
      });
    case "s3":
      return new S3Backend({
        endpoint: target.endpoint,
        region: target.region,
        bucket: target.bucket,
        prefix: target.prefix,
        pathStyle: target.pathStyle || Boolean(target.endpoint),
        accessKeyId: target.accessKeyId,
        secretAccessKey: secret("secretAccessKey") ?? "",
      });
    case "azure":
      return new AzureBackend({
        account: target.account,
        container: target.container,
        prefix: target.prefix,
        endpoint: target.azureEndpoint,
        accountKey: target.azureAuth === "key" ? secret("accountKey") : null,
        sasToken: target.azureAuth === "sas" ? secret("sasToken") : null,
      });
    case "smb": {
      if (mounts(target)) {
        const options = mountOptions(target, secret("sharePassword"));
        return new ShareBackend({
          sharePath: mountedFolder(target),
          user: "",
          password: null,
          prepare: () => ensureMounted(options),
        });
      }
      const windows = process.platform === "win32";
      return new ShareBackend({
        sharePath: target.sharePath,
        user: windows ? target.shareUser : "",
        password: windows ? secret("sharePassword") : null,
        prepare: windows ? undefined : () => ensureFolderMounted(target.sharePath),
      });
    }
  }
}

/** A saved storage, opened, or null when it isn't there (or failed its test). */
export async function savedBackend(placeId: string | null): Promise<Backend | null> {
  const stored = await readStored();
  const place = (stored.places ?? []).find((item) => item.id === placeId);
  if (!place || !place.verified) return null;
  const target = { ...DEFAULT_TARGET, ...place.target };
  return openBackend(target, (name) => (place.secrets?.[name] ? open(place.secrets[name]) : null));
}

/** "" keeps a saved secret, null removes it, anything else replaces it. */
export type SecretInput = Partial<Record<SecretName, string | null>>;

/** The secrets to use for a test or save: typed ones first, then the saved ones. */
function mergeSecrets(
  given: SecretInput,
  saved: Partial<Record<SecretName, string>> = {},
): { plain: (name: SecretName) => string | null; sealed: Partial<Record<SecretName, string>> } {
  const sealed: Partial<Record<SecretName, string>> = {};
  for (const name of SECRET_NAMES) {
    const value = given[name];
    if (value === null) continue;
    if (value) sealed[name] = seal(value);
    else if (saved[name]) sealed[name] = saved[name];
  }
  return { sealed, plain: (name) => (sealed[name] ? open(sealed[name]) : null) };
}

/**
 * The Test button: connects with what was typed and checks writing, reading, listing and
 * deleting. For SFTP and SCP it reports the server's key, to be trusted with Save.
 */
export async function testStorage(
  input: StorageTarget,
  given: SecretInput,
  placeId?: string | null,
): Promise<{ steps: StorageStep[]; hostKey: string | null; ok: boolean }> {
  const steps: StorageStep[] = [];
  let target: StorageTarget;
  try {
    target = cleanTarget(input);
  } catch (err) {
    return {
      steps: [{ ok: false, text: err instanceof Error ? err.message : String(err) }],
      hostKey: null,
      ok: false,
    };
  }
  const saved = await editedPlace(placeId);
  const { plain } = mergeSecrets(given, saved?.secrets);
  const ssh = target.kind === "sftp" || target.kind === "scp" || target.kind === "rsync";
  let backend: Backend | null = null;
  try {
    backend = openBackend(target, plain, ssh ? null : target.hostKey);
    if (backend instanceof RsyncBackend) {
      // rsync here, then (over SSH) the sign-in and rsync on the storage server: each its own step.
      const checks = await backend.diagnose();
      steps.push(...checks);
      if (checks.some((step) => !step.ok)) return { steps, hostKey: backend.seenKey, ok: false };
      if (target.kind === "rsyncd") {
        await backend.list("");
        steps.push({
          ok: true,
          text: `Reached the rsync module "${target.rsyncModule}" on ${target.host}:${target.port} as ${target.username}.`,
        });
      }
    } else if (backend instanceof SshBackend) {
      await backend.open();
      steps.push({
        ok: true,
        text: `Signed in to ${target.host}:${target.port} as ${target.username}.`,
      });
    }
    if ((backend instanceof SshBackend || backend instanceof RsyncBackend) && ssh) {
      const before = saved?.target;
      const pinned =
        before && before.host === target.host && before.port === target.port
          ? before.hostKey
          : null;
      steps.push(
        pinned && pinned !== backend.seenKey
          ? {
              ok: false,
              text: `The server's key is now ${backend.seenKey}, not the trusted ${pinned}. Save only if the server was really replaced.`,
            }
          : { ok: true, text: `Server key: ${backend.seenKey}` },
      );
    }
    const ok = await probe(backend, steps);
    const seen =
      backend instanceof SshBackend || backend instanceof RsyncBackend ? backend.seenKey : null;
    return { steps, hostKey: seen, ok: ok && steps.every((step) => step.ok) };
  } catch (err) {
    steps.push({ ok: false, text: err instanceof Error ? err.message : String(err) });
    return {
      steps,
      hostKey:
        backend instanceof SshBackend || backend instanceof RsyncBackend ? backend.seenKey : null,
      ok: false,
    };
  } finally {
    backend?.close();
  }
}

/**
 * The storage being edited: the one with this id, or (no id given, as older callers do) the only
 * one saved. null: a new one.
 */
async function editedPlace(placeId: string | null | undefined): Promise<StoredPlace | null> {
  const places = (await readStored()).places ?? [];
  if (placeId) return places.find((place) => place.id === placeId) ?? null;
  return placeId === undefined && places.length === 1 ? places[0] : null;
}

/** The kinds a storage is used by. */
function usersOf(stored: Stored, id: string): DataKind[] {
  return (["backups", "audit"] as const).filter((what) => placeFor(stored, what)?.id === id);
}

const KIND_NAME: Record<DataKind, string> = { backups: "Config Backups", audit: "The audit log" };

/**
 * Saves a storage and tests it at once; it can only be used once the test passes. For SFTP and
 * SCP, `hostKey` is the key shown by the Test, which is trusted from now on. `placeId`: the
 * storage to change; null adds a new one; left out, the only one saved (or a new one).
 */
export async function saveStorage(
  input: StorageTarget,
  given: SecretInput,
  hostKey: string | null,
  placeId?: string | null,
): Promise<{ view: StorageView; steps: StorageStep[]; placeId: string }> {
  const target = cleanTarget(input);
  const ssh = target.kind === "sftp" || target.kind === "scp" || target.kind === "rsync";
  const stored = await readStored();
  const existing = await editedPlace(placeId);
  if (placeId && !existing) throw new Error("That storage is no longer there.");
  const old = existing ? { ...DEFAULT_TARGET, ...existing.target } : null;
  const holding = existing
    ? usersOf(stored, existing.id).filter((what) => onlyThere(stored, what))
    : [];
  if (holding.length && old && !samePlace(old, target)) {
    throw new Error(
      `${KIND_NAME[holding[0]]} ${holding[0] === "backups" ? "are" : "is"} kept on this storage only (Remote). Choose Local only for ${holding.length > 1 ? "both" : holding[0] === "backups" ? "them" : "it"} first; that brings the data back. Then point this storage somewhere else.`,
    );
  }
  if (ssh) {
    target.hostKey =
      hostKey ?? (old && old.host === target.host && old.port === target.port ? old.hostKey : null);
    if (!target.hostKey)
      throw new Error("Press Test first, check the server's key, then Save to trust it.");
  } else {
    target.hostKey = null;
  }
  const { sealed, plain } = mergeSecrets(given, existing?.secrets);
  const need: Record<string, SecretName | null> = {
    sftp: target.auth === "key" ? "privateKey" : "password",
    scp: target.auth === "key" ? "privateKey" : "password",
    rsync: target.auth === "key" ? "privateKey" : "password",
    rsyncd: "password",
    s3: "secretAccessKey",
    azure: target.azureAuth === "key" ? "accountKey" : "sasToken",
    smb: null,
  };
  const required = need[target.kind];
  if (required && !sealed[required]) throw new Error("Enter the password, key or token for it.");
  // Only the secrets this kind uses are kept.
  const used: Record<string, SecretName[]> = {
    sftp: ["password", "privateKey", "passphrase"],
    scp: ["password", "privateKey", "passphrase"],
    rsync: ["password", "privateKey", "passphrase"],
    rsyncd: ["password"],
    s3: ["secretAccessKey"],
    azure: ["accountKey", "sasToken"],
    smb: ["sharePassword"],
  };
  const secrets = Object.fromEntries(
    Object.entries(sealed).filter(([name]) => used[target.kind].includes(name as SecretName)),
  );
  const steps: StorageStep[] = [];
  const backend = openBackend(target, plain);
  let verified = false;
  try {
    verified = await probe(backend, steps);
  } catch (err) {
    steps.push({ ok: false, text: err instanceof Error ? err.message : String(err) });
  } finally {
    backend.close();
  }
  if (!verified && holding.length && existing?.verified) {
    // Data lives only on this storage: settings that fail would hide it all. The working ones stay.
    steps.push({
      ok: false,
      text: "Not saved: data is kept on this storage only, so the settings that work are kept until new ones pass the test.",
    });
    return { view: await loadStorage(), steps, placeId: existing.id };
  }
  // Saved even when the test fails, so it can be fixed step by step. Nothing is sent to it, and
  // it can't be chosen for backups or the audit log, until it passes.
  const id = existing?.id ?? `s-${randomBytes(4).toString("hex")}`;
  await updateStored((current) => {
    const places = current.places ?? [];
    const place: StoredPlace = { id, target, secrets, verified };
    return {
      ...current,
      places: places.some((item) => item.id === id)
        ? places.map((item) => (item.id === id ? place : item))
        : [...places, place],
    };
  });
  (await import("./files.server.ts")).resetStorage();
  return { view: await loadStorage(), steps, placeId: id };
}

/** Removes a storage (left out: the only one saved). Not while backups or the audit log use it. */
export async function removeStorage(placeId?: string | null): Promise<StorageView> {
  const stored = await readStored();
  const place = await editedPlace(placeId ?? undefined);
  if (!place) return loadStorage();
  const using = usersOf(stored, place.id);
  const active = using.filter(
    (what) => (stored[what] ?? "local") !== "local" || stored.pull?.[what],
  );
  if (active.length) {
    const what = active[0];
    throw new Error(
      onlyThere(stored, what)
        ? `${KIND_NAME[what]} ${what === "backups" ? "are" : "is"} kept on this storage only. Choose Local only for ${what === "backups" ? "them" : "it"} first; that brings the data back.`
        : `${KIND_NAME[what]} ${what === "backups" ? "are" : "is"} copied to this storage. Choose Local only, or another storage, for ${what === "backups" ? "them" : "it"} first.`,
    );
  }
  await updateStored((current) => ({
    ...current,
    places: (current.places ?? []).filter((item) => item.id !== place.id),
    backupsPlace: current.backupsPlace === place.id ? null : current.backupsPlace,
    auditPlace: current.auditPlace === place.id ? null : current.auditPlace,
  }));
  (await import("./files.server.ts")).resetStorage();
  return loadStorage();
}

/**
 * Stops bringing data back after leaving Remote (the storage is gone, or can't be
 * reached any more). What was already copied here stays; anything not copied yet is left on
 * the storage, or lost with it. Changing or removing the storage is then allowed again.
 */
export async function skipBringingBack(what: "backups" | "audit"): Promise<StorageView> {
  const stored = await readStored();
  if (!stored.pull?.[what]) return loadStorage();
  await updateStored((current) => ({ ...current, pull: { ...current.pull, [what]: false } }));
  (await import("./files.server.ts")).forgetListing();
  return loadStorage();
}

/**
 * Where backups or the audit log are kept, and on which storage. Local + Remote and Remote need a
 * storage that passed its test, and a license. Leaving Remote brings the data back first (see
 * sync), and until that is done the storage can't change. `placeId` left out: the storage this
 * kind uses already, or the only one saved.
 */
export async function setMode(
  what: DataKind,
  mode: StorageMode,
  placeId?: string | null,
): Promise<StorageView> {
  const stored = await readStored();
  const from = placeFor(stored, what) ? (stored[what] ?? "local") : "local";
  const current = placeFor(stored, what);
  const places = stored.places ?? [];
  const place = placeId
    ? (places.find((item) => item.id === placeId) ?? null)
    : (current ?? (places.length === 1 ? places[0] : null));
  if (placeId && !place) throw new Error("That storage is no longer there.");
  const moving = Boolean(current && place && current.id !== place.id);
  if (mode === from && !moving) return loadStorage();
  if (mode !== "local") {
    if (!place)
      throw new Error(
        places.length
          ? "Choose the storage to keep it on."
          : "Add a storage first (below), and make sure its test passes.",
      );
    if (!place.verified)
      throw new Error("That storage hasn't passed its test yet. Test and save it first.");
    if (!(await storageLicensed()))
      throw new Error("Keeping data on storage needs PortBee Pro or Enterprise.");
  }
  if (moving && onlyThere(stored, what)) {
    throw new Error(
      `${KIND_NAME[what]} ${what === "backups" ? "are" : "is"} kept on ${describe(current!)} only. Choose Local only first; that brings the data back. Then pick another storage.`,
    );
  }
  await updateStored((latest) => ({
    ...latest,
    [what]: mode,
    // The storage stays chosen after Local only: data being brought back comes from it.
    [what === "backups" ? "backupsPlace" : "auditPlace"]:
      mode === "local" ? (current?.id ?? null) : place!.id,
    // Leaving Remote: bring everything back. Going there from Local + Remote: nothing extra.
    pull: {
      ...latest.pull,
      [what]: from === "remote" && mode !== "remote" ? true : (latest.pull?.[what] ?? false),
    },
    // The audit cursor counts what the storage already has: a new storage, or starting from Local only, gets everything.
    ...(what === "audit" && (from === "local" || moving) ? { auditCursor: null } : {}),
  }));
  const files = await import("./files.server.ts");
  files.resetStorage();
  files.sendSoon();
  return loadStorage();
}

function describe(place: StoredPlace): string {
  return (
    place.target.label ||
    place.target.host ||
    place.target.bucket ||
    place.target.container ||
    place.target.sharePath ||
    "the storage"
  );
}

/**
 * A username or server name that starts with "-", or holds spaces or control characters, could be
 * read as an option by rsync or ssh (audit S-29).
 */
function checkNameAndHost(username: string, host: string): void {
  // eslint-disable-next-line no-control-regex -- finding control characters is the point
  const bad = (value: string) => value.startsWith("-") || /[\s\u0000-\u001f\u007f]/.test(value);
  if (bad(username))
    throw new Error("The username can't start with - or contain spaces or control characters.");
  if (bad(host))
    throw new Error("The server's name or address can't start with - or contain spaces.");
}
