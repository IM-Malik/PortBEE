import path from "node:path";
import { open, seal } from "../crypto/secret-box.server.ts";
import { VENDORS, vendorProfile, type VendorId } from "../vendors/catalog.ts";
import type { BackupSettings, CommandSet, Schedule } from "./types.ts";
import { readJsonFile, withFileLock, writeJsonFile } from "../files/json-file.server.ts";
import { currentKeyId, ENCRYPT_CHOICES, type EncryptWhere } from "./encryption.server.ts";

type Stored = {
  /** Where config copies are encrypted (S-18): off, here, on storage, or both. */
  encrypt?: EncryptWhere;
  /** Devices backed up at the same time. */
  atOnce?: number;
  /** Cisco's commands, from before vendors. Read as Cisco's; new saves go to vendorCommands. */
  commands?: string[];
  vendorCommands?: Partial<Record<VendorId, string[]>>;
  /** The single schedule of older versions; now a backup job (see saved-jobs.server.ts). */
  schedule?: Partial<Schedule>;
  keep?: number;
  /** The saved backup account. The password is encrypted (see crypto/secret-box). */
  account?: { user: string; pass: string } | null;
  /** Accounts for one vendor (a firewall often has its own admin). Used instead of the main one. */
  vendorAccounts?: Partial<Record<VendorId, { user: string; pass: string }>>;
  /** When the old single schedule last ran; carried over to its job. */
  lastScheduledRun?: string | null;
};

const file = () => path.join(process.cwd(), "data", "backup-settings.json");
export const DEFAULT_KEEP = 30;
/** Devices a backup run signs in to at the same time (E-5). More is quicker, but each is an SSH session and a TACACS/RADIUS check. */
export const DEFAULT_AT_ONCE = 5;
export const AT_ONCE_CHOICES = [1, 3, 5, 10] as const;

/** No file yet: nothing set. A file that can't be read throws, so a save never replaces it (C-1). */
async function read(): Promise<Stored> {
  return readJsonFile<Stored>(file(), () => ({}));
}

/** Read, change and write this file one change at a time (C-2). */
function locked<T>(work: () => Promise<T>): Promise<T> {
  return withFileLock(file(), work);
}

async function write(next: Stored) {
  await writeJsonFile(file(), next, { mode: 0o600 });
}

/** The raw settings file, for other backup modules (the old "Copy to a server" settings were kept here). */
export async function readStore(): Promise<Stored & { remote?: unknown; remoteMoved?: unknown }> {
  return read();
}

/** Changes the raw settings file, with no other change to it in between. */
export function updateStore(
  change: (stored: Stored & { remote?: unknown; remoteMoved?: unknown }) => Stored | null,
): Promise<void> {
  return locked(async () => {
    const next = change(await read());
    if (next) await write(next);
  });
}

export async function loadSettings(): Promise<BackupSettings> {
  const stored = await read();
  return {
    commands: commandSet(stored),
    keep: stored.keep ?? DEFAULT_KEEP,
    atOnce: (AT_ONCE_CHOICES as readonly number[]).includes(stored.atOnce ?? 0)
      ? stored.atOnce!
      : DEFAULT_AT_ONCE,
    encrypt: encryptOf(stored),
    keyId: await currentKeyId(),
    accountUser: stored.account?.user ?? null,
    vendorAccounts: Object.fromEntries(
      Object.entries(stored.vendorAccounts ?? {}).map(([vendor, account]) => [
        vendor,
        account?.user ?? "",
      ]),
    ) as Partial<Record<VendorId, string>>,
  };
}

const encryptOf = (stored: Stored): EncryptWhere =>
  ENCRYPT_CHOICES.includes(stored.encrypt as EncryptWhere) ? stored.encrypt! : "off";

/** Where config copies are encrypted now. */
export async function encryptWhere(): Promise<{ here: boolean; storage: boolean }> {
  const where = encryptOf(await read());
  return {
    here: where === "here" || where === "both",
    storage: where === "storage" || where === "both",
  };
}

/** Sets where config copies are encrypted. Copies already saved stay as they are. */
export async function saveEncrypt(encrypt: EncryptWhere): Promise<BackupSettings> {
  if (!ENCRYPT_CHOICES.includes(encrypt)) throw new Error("Choose where backups are encrypted.");
  await locked(async () => write({ ...(await read()), encrypt }));
  return loadSettings();
}

function commandSet(stored: Stored): CommandSet {
  const out = {} as CommandSet;
  for (const vendor of VENDORS) {
    const own = stored.vendorCommands?.[vendor.id];
    const legacy = vendor.id === "cisco" ? stored.commands : undefined;
    out[vendor.id] = own?.length ? own : legacy?.length ? legacy : vendor.backup.defaultCommands;
  }
  return out;
}

/** Throws with a clear reason if a command could change the device or is not allowed. */
export function checkCommands(commands: string[], vendor: VendorId = "cisco"): string[] {
  const rule = vendorProfile(vendor).backup;
  // Tidy, and drop repeats (the output of a repeated command could not be told apart).
  const clean = [
    ...new Set(commands.map((line) => line.trim().replace(/\s+/g, " ")).filter(Boolean)),
  ];
  if (clean.length === 0) throw new Error("Add at least one command.");
  if (clean.length > 20) throw new Error("Use at most 20 commands.");
  for (const command of clean) {
    if (!rule.allowed.test(command)) {
      throw new Error(
        `"${command}" is not allowed. ${vendorProfile(vendor).short} backups only run commands that read: ${rule.allowedText}.`,
      );
    }
    // Pipes that write files or run other commands are refused too.
    if (
      /;|[|]\s*(copy|write|conf|reload|delete|erase|redirect|tee|append|archive)/i.test(command) ||
      command.length > 200
    ) {
      throw new Error(`"${command}" is not allowed.`);
    }
  }
  return clean;
}

export async function saveCommands(vendor: VendorId, commands: string[]): Promise<BackupSettings> {
  const checked = checkCommands(commands, vendor);
  await locked(async () => {
    const stored = await read();
    const vendorCommands = { ...stored.vendorCommands, [vendor]: checked };
    if (vendor === "cisco") delete stored.commands;
    await write({ ...stored, vendorCommands });
  });
  return loadSettings();
}

export async function resetCommands(vendor: VendorId): Promise<BackupSettings> {
  await locked(async () => {
    const stored = await read();
    const vendorCommands = { ...stored.vendorCommands };
    delete vendorCommands[vendor];
    if (vendor === "cisco") delete stored.commands;
    await write({ ...stored, vendorCommands });
  });
  return loadSettings();
}

/** How many copies are kept per device. */
export async function saveKeep(keep: number): Promise<BackupSettings> {
  if (!Number.isInteger(keep) || keep < 1 || keep > 365)
    throw new Error("Keep between 1 and 365 copies per device.");
  await locked(async () => write({ ...(await read()), keep }));
  return loadSettings();
}

/** How many devices a backup run backs up at the same time. */
export async function saveAtOnce(atOnce: number): Promise<BackupSettings> {
  if (!(AT_ONCE_CHOICES as readonly number[]).includes(atOnce))
    throw new Error("Choose 1, 3, 5 or 10 devices at once.");
  await locked(async () => write({ ...(await read()), atOnce }));
  return loadSettings();
}

/** Saves the main backup account, or (with a vendor) the account used only for that vendor. */
export async function saveAccount(
  user: string,
  pass: string,
  vendor?: VendorId,
): Promise<BackupSettings> {
  const account = { user, pass: seal(pass) };
  await locked(async () => {
    const stored = await read();
    if (vendor)
      await write({ ...stored, vendorAccounts: { ...stored.vendorAccounts, [vendor]: account } });
    else await write({ ...stored, account });
  });
  return loadSettings();
}

export async function clearAccount(vendor?: VendorId): Promise<BackupSettings> {
  await locked(async () => {
    const stored = await read();
    if (vendor) {
      const vendorAccounts = { ...stored.vendorAccounts };
      delete vendorAccounts[vendor];
      await write({ ...stored, vendorAccounts });
    } else {
      await write({ ...stored, account: null });
    }
  });
  return loadSettings();
}

/**
 * The saved backup account with its password, for the server's own use only.
 * With a vendor: that vendor's own account if one is saved, otherwise the main one.
 */
export async function accountLogin(
  vendor?: VendorId,
): Promise<{ username: string; password: string } | null> {
  const stored = await read();
  const account = (vendor ? stored.vendorAccounts?.[vendor] : undefined) ?? stored.account;
  if (!account) return null;
  return { username: account.user, password: open(account.pass) };
}

/** Every saved account at once, so a scheduled run decrypts each only once. */
export async function accountLogins(): Promise<
  (vendor: VendorId) => { username: string; password: string } | null
> {
  const stored = await read();
  const cache = new Map<VendorId, { username: string; password: string } | null>();
  return (vendor) => {
    if (!cache.has(vendor)) {
      const account = stored.vendorAccounts?.[vendor] ?? stored.account;
      cache.set(vendor, account ? { username: account.user, password: open(account.pass) } : null);
    }
    return cache.get(vendor) ?? null;
  };
}

/** Whether any backup account is saved. */
export async function hasAccount(): Promise<boolean> {
  const stored = await read();
  return Boolean(stored.account) || Object.values(stored.vendorAccounts ?? {}).some(Boolean);
}
