import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/** How often a held lock says "still running", and when one that stopped saying so is left over. */
const REFRESH_MS = 2 * 60_000;
const STALE_MS = 10 * 60_000;

/**
 * A lock file for scheduled runs, so two copies of a scheduler (a hot reload, two processes) never
 * run at once (audit C-4). While held, its time is refreshed every 2 minutes, so a long run (a
 * backup of hundreds of devices) keeps it however long it takes. A lock not refreshed for 10
 * minutes is left over from a crash and is taken over.
 *
 * Returns a release function, or null when another run holds the lock.
 */
export async function holdRunLock(file: string): Promise<(() => Promise<void>) | null> {
  await mkdir(path.dirname(file), { recursive: true });
  try {
    await writeFile(file, String(Date.now()), { flag: "wx" });
  } catch {
    try {
      const since = Number(await readFile(file, "utf8"));
      if (!Number.isFinite(since) || Date.now() - since > STALE_MS) {
        await rm(file, { force: true });
        return holdRunLock(file);
      }
    } catch {
      // Gone meanwhile: the next try takes it.
    }
    return null;
  }
  const timer = setInterval(() => {
    void writeFile(file, String(Date.now())).catch(() => undefined);
  }, REFRESH_MS);
  timer.unref?.();
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    clearInterval(timer);
    await rm(file, { force: true });
  };
}

export const RUN_LOCK_TIMES = { REFRESH_MS, STALE_MS };
