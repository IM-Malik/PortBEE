import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Encrypts small secrets (the saved backup account, the LDAP bind password) before they are
 * written to the data folder, with AES-256-GCM.
 *
 * The key lives in data/encryption-key (readable only by the server's user). This keeps the
 * secrets out of plain sight in data files, copies and backups of the JSON. It does not protect
 * against someone who can read the whole data folder, which is why it should stay private.
 */
let key: Buffer | null = null;

/**
 * The key. Made only when there is no key file at all (a fresh install). A key file that exists but
 * can't be read, or doesn't hold a key, stops with a clear error instead (audit S-17): replacing it
 * would make every saved secret (device logins, sign-in, storage and alert settings) unreadable
 * for good.
 */
function encryptionKey(): Buffer {
  if (key) return key;
  const file = path.join(process.cwd(), "data", "encryption-key");
  let text: string | null = null;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      throw new Error(
        `data/encryption-key can't be read (${code ?? "read error"}). It holds the key to every saved password, so PortBee won't replace it. Give the PortBee user read access to it again (it should be owned by that user, mode 600), or put back a copy, then restart PortBee.`,
        { cause: err },
      );
    }
  }
  if (text !== null) {
    const existing = Buffer.from(text.trim(), "base64");
    if (existing.length !== 32) {
      throw new Error(
        "data/encryption-key is damaged (it doesn't hold a 32-byte key). It holds the key to every saved password, so PortBee won't replace it. Put back a copy of it (from a backup of the data folder, or updates/data-before), then restart PortBee. Only if none exists: move the file aside, restart, and type the saved passwords in again.",
      );
    }
    return (key = existing);
  }
  const made = randomBytes(32);
  mkdirSync(path.dirname(file), { recursive: true });
  try {
    // "wx": never over a key another request made a moment ago.
    writeFileSync(file, `${made.toString("base64")}\n`, { mode: 0o600, flag: "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return encryptionKey();
    throw err;
  }
  return (key = made);
}

/** "v1.<iv>.<tag>.<ciphertext>", all base64url. */
export function seal(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv, cipher.getAuthTag(), body]
    .map((part) => (typeof part === "string" ? part : part.toString("base64url")))
    .join(".");
}

export function open(sealed: string): string {
  const [version, iv, tag, body] = sealed.split(".");
  if (version !== "v1" || !iv || !tag || body === undefined) throw new Error("Unreadable secret.");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(body, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

/** For tests that change folders. */
export function forgetKeyForTests() {
  key = null;
}
