import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { lockMatches } from "./install-lock.mjs";

/**
 * This installation's ID, like PBI-7K3Q-M9XA-2FTD (PortBee Installation; IDs made before the rename
 * started with PCI- and are rewritten as PBI- with the same characters, so they stay the same installation). Made once, on first use, and kept in
 * data/install-id. A license key can be locked to one ID, so it works only on that installation.
 * Copying the whole data folder to another server copies the ID too (that is the same installation,
 * moved); a fresh install gets a new one.
 */
const file = () => path.join(process.cwd(), "data", "install-id");

// No 0/O or 1/I, so it can be read out over the phone.
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const FORMAT = /^(PBI|PCI)-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/;

let cached: { dir: string; id: string } | null = null;

function makeId(): string {
  const chars = [...randomBytes(12)].map((byte) => ALPHABET[byte % ALPHABET.length]).join("");
  return `PBI-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

export async function installId(): Promise<string> {
  const dir = process.cwd();
  if (cached?.dir === dir) return cached.id;
  let id: string | null = null;
  try {
    const text = (await readFile(file(), "utf8")).trim();
    if (FORMAT.test(text)) id = `PBI-${text.slice(4)}`;
    // An ID from before the rename: write it back under the new name (the same installation).
    if (id && text !== id) await writeFile(file(), `${id}\n`, { encoding: "utf8", mode: 0o600 });
  } catch {
    // Not made yet.
  }
  if (!id) {
    id = makeId();
    await mkdir(path.dirname(file()), { recursive: true });
    // "wx": if another request made it a moment ago, keep theirs.
    try {
      await writeFile(file(), `${id}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
    } catch {
      id = (await readFile(file(), "utf8")).trim();
    }
  }
  cached = { dir, id };
  return id;
}

/**
 * Why a key cannot be used on this installation, or null when it can. Says nothing about which
 * installation the key is for: that is no help to an honest customer, only to someone with a key
 * that isn't theirs.
 */
export function wrongInstall(
  license: { install?: string; lock?: string },
  here: string,
): string | null {
  if (license.lock) {
    if (lockedHere(license.lock, here)) return null;
  } else if (!license.install || license.install.slice(4) === here.slice(4)) {
    // No lock (works anywhere), or an early key that named its installation outright.
    return null;
  }
  return "This license key is for a different installation, so it can't be used here. To get a key for this server, send its installation ID (shown on this page) with your order.";
}

// The check is slow on purpose (see install-lock.mjs), and the status is read often: remember answers.
const answers = new Map<string, boolean>();
function lockedHere(lock: string, here: string): boolean {
  const key = `${lock}|${here}`;
  let answer = answers.get(key);
  if (answer === undefined) {
    answer = lockMatches(lock, here);
    if (answers.size > 50) answers.clear();
    answers.set(key, answer);
  }
  return answer;
}
