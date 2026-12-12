import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Clock guard: license keys are checked offline against the server's clock, so a clock turned
 * back could keep an expired key working. PortBee remembers the latest time it has seen, and
 * license dates are counted from that whenever the clock is well behind it.
 *
 * "The latest time seen" is data/.clock, written by PortBee as time goes by (at most once an hour).
 * Other files' "last changed" times no longer count (audit L-1): a copy made with their times kept
 * (cp -a, going back with data) or a clock that was wrong in the future for a while could otherwise
 * lock a paying customer out for years, with no way to undo it. The owner can now say the clock is
 * right (License page): that rewrites data/.clock, and is recorded in the audit log.
 *
 * Small differences (time zones, a clock corrected by NTP) do nothing: only a clock more than
 * TOLERANCE behind counts as turned back.
 */
const TOLERANCE = 2 * 86_400_000;
const WRITE_EVERY = 60 * 60_000;
const LOOK_EVERY = 10 * 60_000;

const dataDir = () => path.join(process.cwd(), "data");
const markPath = () => path.join(dataDir(), ".clock");

let seen = 0;
let written = 0;
let lookedAt = 0;
let lookedDir = "";

async function evidence(): Promise<number> {
  try {
    const mark = JSON.parse(await readFile(markPath(), "utf8")) as { seen?: string };
    const time = Date.parse(mark.seen ?? "");
    return Number.isFinite(time) ? time : 0;
  } catch {
    // Not written yet, or removed.
    return 0;
  }
}

async function remember(time: number) {
  try {
    const temp = `${markPath()}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify({ seen: new Date(time).toISOString() }), { mode: 0o600 });
    await rename(temp, markPath());
    written = time;
  } catch {
    // Read-only or missing data folder: the guard still works from memory.
  }
}

/**
 * The time to count license dates from: the clock, or the latest time seen when the clock is
 * more than two days behind it. `behind` says when that happened, for a notice.
 */
export async function licenseNow(): Promise<{ now: Date; behind: string | null }> {
  const clock = Date.now();
  // Look at the files again now and then (and whenever the working folder changes, as in tests).
  if (clock - lookedAt > LOOK_EVERY || clock < lookedAt || lookedDir !== dataDir()) {
    if (lookedDir !== dataDir()) {
      seen = 0;
      written = 0;
    }
    seen = Math.max(seen, await evidence());
    lookedAt = clock;
    lookedDir = dataDir();
  }
  if (clock >= seen) {
    seen = clock;
    if (clock - written > WRITE_EVERY) await remember(clock);
    return { now: new Date(clock), behind: null };
  }
  if (seen - clock <= TOLERANCE) return { now: new Date(clock), behind: null };
  return { now: new Date(seen), behind: new Date(seen).toISOString() };
}

/**
 * The owner says this server's clock is right now (after it was wrong in the future, say): the
 * latest time seen becomes now. Returns what it was. The caller records it in the audit log.
 */
export async function trustClockNow(): Promise<{ was: string | null; now: string }> {
  const before = Math.max(seen, await evidence());
  const clock = Date.now();
  seen = clock;
  lookedAt = clock;
  lookedDir = dataDir();
  written = 0;
  await remember(clock);
  return {
    was: before > clock ? new Date(before).toISOString() : null,
    now: new Date(clock).toISOString(),
  };
}

/** For tests: forget what was seen. */
export function resetClockGuardForTests() {
  seen = 0;
  written = 0;
  lookedAt = 0;
  lookedDir = "";
}
