import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { open, seal } from "../crypto/secret-box.server.ts";
import { readJsonFile, updateJsonFile } from "../files/json-file.server.ts";

/**
 * Encrypting config backups (audit S-18). Device configs hold enable secrets, VPN pre-shared keys,
 * SNMP communities and RADIUS/TACACS keys, so a copy can be encrypted here, on storage, or both
 * (Config Backups → Versions and logins → Encryption).
 *
 * Each encrypted copy is AES-256-GCM with its own random IV, and starts with a short header naming
 * the key it was made with:
 *
 *   "PORTBEE-ENC1\n" | key id (8 bytes) | IV (12) | tag (16) | ciphertext
 *
 * The keys are kept in data/backup-keys.json (each sealed with data/encryption-key). A key is
 * never replaced or removed: importing one (on a rebuilt server, say) adds it and makes it the one
 * new copies use, and older copies still open with the key they were made with. The owner can
 * download the current key to keep it somewhere safe, away from this server: without it, encrypted
 * copies on storage can't be read after this server is lost.
 *
 * Reading always works out whether a copy is encrypted, so copies made before or after a change of
 * setting open the same way.
 */

export type EncryptWhere = "off" | "here" | "storage" | "both";
export const ENCRYPT_CHOICES: EncryptWhere[] = ["off", "here", "storage", "both"];

const MAGIC = Buffer.from("PORTBEE-ENC1\n", "utf8");
const ID_BYTES = 8;
const HEADER = MAGIC.length + ID_BYTES + 12 + 16;
/** How a key is written when downloaded, and expected when imported. */
const KEY_PREFIX = "portbee-backup-key-v1:";

type Ring = { current: string | null; keys: { id: string; key: string; added: string }[] };

const file = () => path.join(process.cwd(), "data", "backup-keys.json");
const idOf = (key: Buffer) => createHash("sha256").update(key).digest().subarray(0, ID_BYTES);

async function readRing(): Promise<Ring> {
  return readJsonFile<Ring>(file(), () => ({ current: null, keys: [] }));
}

/** The keys, by id (hex). */
async function keys(): Promise<Map<string, Buffer>> {
  const ring = await readRing();
  return new Map(ring.keys.map((item) => [item.id, Buffer.from(open(item.key), "base64")]));
}

/** The key new copies use, made the first time one is needed. */
async function currentKey(): Promise<{ id: Buffer; key: Buffer }> {
  const ring = await updateJsonFile<Ring>(
    file(),
    () => ({ current: null, keys: [] }),
    (now) => {
      if (now.current && now.keys.some((item) => item.id === now.current)) return now;
      const key = randomBytes(32);
      const id = idOf(key).toString("hex");
      return {
        current: id,
        keys: [
          ...now.keys,
          { id, key: seal(key.toString("base64")), added: new Date().toISOString() },
        ],
      };
    },
    { mode: 0o600 },
  );
  const item = ring.keys.find((entry) => entry.id === ring.current)!;
  return { id: Buffer.from(item.id, "hex"), key: Buffer.from(open(item.key), "base64") };
}

export function isEncrypted(data: Buffer): boolean {
  return data.length >= HEADER && data.subarray(0, MAGIC.length).equals(MAGIC);
}

/** Encrypts a copy with the current key (already encrypted: left as it is). */
export async function encryptBackup(data: Buffer): Promise<Buffer> {
  if (isEncrypted(data)) return data;
  const { id, key } = await currentKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([MAGIC, id, iv, cipher.getAuthTag(), body]);
}

/** The copy as text: decrypted when it is encrypted, as it is otherwise. */
export async function decryptBackup(data: Buffer): Promise<Buffer> {
  if (!isEncrypted(data)) return data;
  let at = MAGIC.length;
  const id = data.subarray(at, (at += ID_BYTES)).toString("hex");
  const iv = data.subarray(at, (at += 12));
  const tag = data.subarray(at, (at += 16));
  const key = (await keys()).get(id);
  if (!key) {
    throw new Error(
      `This backup is encrypted with a key this server doesn't have (key ${shortId(id)}). Import that key in Config Backups → Encryption.`,
    );
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data.subarray(at)), decipher.final()]);
  } catch (err) {
    throw new Error("This encrypted backup is damaged or was changed, so it can't be opened.", {
      cause: err,
    });
  }
}

/** Puts a copy in the form wanted: encrypted or plain. */
export async function asWanted(data: Buffer, encrypted: boolean): Promise<Buffer> {
  return encrypted ? encryptBackup(data) : decryptBackup(data);
}

const shortId = (id: string) => id.slice(0, 8).toUpperCase();

/** The current key's short id, to tell keys apart on the page; null before there is one. */
export async function currentKeyId(): Promise<string | null> {
  const ring = await readRing();
  return ring.current ? shortId(ring.current) : null;
}

/** The current key, as the owner downloads it (made now if there is none yet). */
export async function exportKey(): Promise<{ id: string; text: string }> {
  const { id, key } = await currentKey();
  return { id: shortId(id.toString("hex")), text: `${KEY_PREFIX}${key.toString("base64")}` };
}

/**
 * Adds a downloaded key and makes it the one new copies use. Keys already here stay, so copies
 * made with them still open.
 */
export async function importKey(text: string): Promise<string> {
  const trimmed = text.trim();
  if (!trimmed.startsWith(KEY_PREFIX)) {
    throw new Error(`That isn't a PortBee backup key. It starts with "${KEY_PREFIX}".`);
  }
  const key = Buffer.from(trimmed.slice(KEY_PREFIX.length), "base64");
  if (key.length !== 32) throw new Error("That backup key is incomplete. Copy the whole line.");
  const id = idOf(key).toString("hex");
  await updateJsonFile<Ring>(
    file(),
    () => ({ current: null, keys: [] }),
    (now) => ({
      current: id,
      keys: now.keys.some((item) => item.id === id)
        ? now.keys
        : [...now.keys, { id, key: seal(key.toString("base64")), added: new Date().toISOString() }],
    }),
    { mode: 0o600 },
  );
  return shortId(id);
}
