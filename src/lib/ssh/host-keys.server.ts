import { createHash } from "node:crypto";
import path from "node:path";
import { readJsonFile, withFileLock, writeJsonFile } from "../files/json-file.server.ts";

/**
 * Each device's SSH host key, remembered the first time PortBee connects (trust on first use, audit
 * S-2). Every later connection must show the same key, or PortBee stops before sending the login:
 * otherwise anything that answers on the device's address (a spoofed ARP entry, a wrong DNS record,
 * a reused DHCP address) would be handed the saved username and password.
 *
 * A key that changed is kept as `changed`, so an admin can see it and trust exactly that key
 * ("Trust the new key" on the Devices page) after a replacement, a reset or a firmware reinstall.
 */
export type HostKey = {
  /** "SHA256:…", as `ssh-keygen -lf` shows it. */
  fingerprint: string;
  firstSeen: string;
  /** A different key the device showed since, refused until an admin trusts it. */
  changed?: { fingerprint: string; seenAt: string } | null;
};

type Store = Record<string, HostKey>;

const file = () => path.join(process.cwd(), "data", "host-keys.json");

/** "SHA256:…" of a raw SSH public key, the way OpenSSH writes it. */
export function fingerprintOf(key: Buffer): string {
  return `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;
}

export async function loadHostKeys(): Promise<Store> {
  const stored = await readJsonFile<Store>(file(), () => ({}));
  return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
}

function change(work: (store: Store) => Store | null): Promise<void> {
  return withFileLock(file(), async () => {
    const next = work({ ...(await loadHostKeys()) });
    if (next) await writeJsonFile(file(), next, { mode: 0o600 });
  });
}

/** Remembers the first key a device showed. A device that already has one keeps it. */
export function rememberHostKey(host: string, fingerprint: string): Promise<void> {
  return change((store) =>
    store[host] ? null : { ...store, [host]: { fingerprint, firstSeen: new Date().toISOString() } },
  );
}

/** Notes the different key a device showed, for the admin to see and trust. */
export function noteChangedKey(host: string, fingerprint: string): Promise<void> {
  return change((store) => {
    const known = store[host];
    if (!known || known.changed?.fingerprint === fingerprint) return null;
    return {
      ...store,
      [host]: { ...known, changed: { fingerprint, seenAt: new Date().toISOString() } },
    };
  });
}

/**
 * "Trust the new key": the changed key becomes the device's key. With no changed key noted, the
 * device's key is forgotten, so the next connection remembers whatever it shows.
 */
export async function trustNewKey(
  host: string,
): Promise<{ from: string | null; to: string | null }> {
  let result: { from: string | null; to: string | null } = { from: null, to: null };
  await change((store) => {
    const known = store[host];
    if (!known) return null;
    const next = { ...store };
    if (known.changed)
      next[host] = { fingerprint: known.changed.fingerprint, firstSeen: new Date().toISOString() };
    else delete next[host];
    result = { from: known.fingerprint, to: known.changed?.fingerprint ?? null };
    return next;
  });
  return result;
}

/** Forgets the keys of devices no longer in the list (a reused address then starts fresh). */
export function forgetHostKeys(hosts: string[]): Promise<void> {
  return change((store) => {
    const gone = hosts.filter((host) => store[host]);
    if (!gone.length) return null;
    const next = { ...store };
    for (const host of gone) delete next[host];
    return next;
  });
}

/** The error every tool shows when a device's key changed. Nothing is sent to the device. */
export class HostKeyChangedError extends Error {
  constructor(host: string, known: string, seen: string) {
    super(
      `The SSH key of ${host} has changed since PortBee first connected to it (it was ${known}, now ${seen}). That happens after a replacement, a reset or a firmware reinstall, but it can also mean something else is answering in its place, so PortBee didn't send the login. If the change is expected, an admin clicks "Trust the new key" for this device on the Devices page.`,
    );
    this.name = "HostKeyChangedError";
  }
}
