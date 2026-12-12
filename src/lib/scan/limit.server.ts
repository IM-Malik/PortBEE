/**
 * One limit for the whole server on how many ping processes run at once (audit, "Scans: other
 * notes"). Each Subnet Scan or IPAM scan runs up to 32 addresses at a time; with several people
 * scanning at once that could start hundreds of processes. Past the limit, a check waits for a
 * free slot instead.
 */
export const MAX_PING_PROCESSES = 64;

let running = 0;
const waiting: (() => void)[] = [];

export async function withPingSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= MAX_PING_PROCESSES) await new Promise<void>((resolve) => waiting.push(resolve));
  else running++;
  try {
    return await fn();
  } finally {
    // The slot goes straight to the next one waiting (running stays the same), or is freed.
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

/** For tests: how many run now, and how many wait. */
export function pingSlots() {
  return { running, waiting: waiting.length };
}
