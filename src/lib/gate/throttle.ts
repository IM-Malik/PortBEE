/**
 * Slows down password guessing. Failures are counted per username and per
 * client address inside a sliding window; once either count reaches the limit
 * the sign-in is refused until the oldest failure ages out.
 *
 * It lives in memory, so a restart clears it. That is fine for a login that
 * only has to stop a script from trying thousands of passwords.
 */

export type ThrottleOptions = { limit: number; windowMs: number };

export const defaultThrottle: ThrottleOptions = { limit: 8, windowMs: 15 * 60 * 1000 };

export class LoginThrottle {
  private failures = new Map<string, number[]>();
  private readonly options: ThrottleOptions;
  private readonly now: () => number;

  constructor(options: ThrottleOptions = defaultThrottle, now: () => number = Date.now) {
    this.options = options;
    this.now = now;
  }

  private recent(key: string): number[] {
    const cutoff = this.now() - this.options.windowMs;
    const kept = (this.failures.get(key) ?? []).filter((at) => at > cutoff);
    if (kept.length === 0) this.failures.delete(key);
    else this.failures.set(key, kept);
    return kept;
  }

  /** Seconds the caller must wait, or 0 when a try is allowed. */
  waitSeconds(keys: string[]): number {
    let wait = 0;
    for (const key of keys) {
      const hits = this.recent(key);
      if (hits.length >= this.options.limit) {
        const until = hits[0] + this.options.windowMs;
        wait = Math.max(wait, Math.ceil((until - this.now()) / 1000));
      }
    }
    return wait;
  }

  fail(keys: string[]): void {
    for (const key of keys) {
      const hits = this.recent(key);
      hits.push(this.now());
      this.failures.set(key, hits);
    }
    // Keep memory bounded if someone sprays random usernames.
    if (this.failures.size > 5000) {
      for (const key of [...this.failures.keys()]) this.recent(key);
      if (this.failures.size > 5000) this.failures.clear();
    }
  }

  succeed(keys: string[]): void {
    for (const key of keys) this.failures.delete(key);
  }

  private known = new Map<string, Set<string>>();

  /** Remembers that this user signed in from this address (in memory, at most 20 per user). */
  rememberAddress(username: string, address: string | null): void {
    if (!address) return;
    const key = username.trim().toLowerCase();
    const set = this.known.get(key) ?? new Set<string>();
    set.add(address);
    if (set.size > 20) set.delete(set.values().next().value as string);
    this.known.set(key, set);
    if (this.known.size > 5000) this.known.clear();
  }

  /** True when this user has signed in from this address before. */
  knownAddress(username: string, address: string | null): boolean {
    return Boolean(address && this.known.get(username.trim().toLowerCase())?.has(address));
  }
}

export function throttleKeys(username: string, address: string | null): string[] {
  const keys = [`user:${username.trim().toLowerCase()}`];
  if (address) keys.push(`ip:${address}`);
  return keys;
}
