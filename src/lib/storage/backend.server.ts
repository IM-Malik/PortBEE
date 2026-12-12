import type { StorageStep } from "./types.ts";

/**
 * One place to keep files: an SFTP or SCP server, an S3 bucket, an Azure container or a Windows
 * share. Keys are paths relative to the folder or prefix set up for it, with "/" between parts.
 */
export interface Backend {
  /** Writes a file, making folders as needed. Replaces one that is there. */
  put(key: string, data: Buffer): Promise<void>;
  /** The file, or null when there is none. */
  get(key: string): Promise<Buffer | null>;
  /** Every key under `prefix` (folders included, recursively), sorted. */
  list(prefix: string): Promise<string[]>;
  /** Removes a file. No error when it is already gone. */
  remove(key: string): Promise<void>;
  close(): void;
}

/** A key as the backends accept it: relative, "/" separated, no "." or ".." parts. */
export function checkKey(key: string): string {
  const parts = key.split("/");
  if (
    !key ||
    key.startsWith("/") ||
    parts.some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Error(`Not a storage path: ${key}`);
  }
  return key;
}

/** A prefix to list: empty for everything, otherwise ending in "/". */
export function checkPrefix(prefix: string): string {
  if (!prefix) return "";
  checkKey(prefix.replace(/\/$/, ""));
  return prefix.endsWith("/") ? prefix : `${prefix}/`;
}

/**
 * What the Test button checks: write, read back, list and delete a small file. All four are
 * needed: Remote reads and lists, and retention deletes.
 */
export async function probe(backend: Backend, steps: StorageStep[]): Promise<boolean> {
  const key = `.portbee-test/${Date.now().toString(36)}.txt`;
  const body = Buffer.from(`PortBee storage test ${new Date().toISOString()}\n`);
  const step = async (text: string, fn: () => Promise<void>) => {
    try {
      await fn();
      steps.push({ ok: true, text });
      return true;
    } catch (err) {
      steps.push({
        ok: false,
        text: `${text.replace(/\.$/, "")}: no. ${err instanceof Error ? err.message : String(err)}`,
      });
      return false;
    }
  };
  if (!(await step("Can write a file.", () => backend.put(key, body)))) return false;
  const read = await step("Can read it back.", async () => {
    const back = await backend.get(key);
    if (!back || !back.equals(body))
      throw new Error("what came back differs from what was written");
  });
  const listed = await step("Can list files.", async () => {
    if (!(await backend.list(".portbee-test/")).includes(key))
      throw new Error("the file is not in the list");
  });
  const removed = await step("Can delete files.", async () => {
    await backend.remove(key);
    if ((await backend.get(key)) !== null) throw new Error("the file is still there");
  });
  return read && listed && removed;
}
