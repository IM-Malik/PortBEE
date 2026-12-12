import { useEffect, useState } from "react";
import { lookupVendors } from "./functions";
import { macHex } from "./vendor";

// One cache for the whole page, so a MAC is only ever looked up once.
const cache = new Map<string, string | null>();
const pending = new Set<string>();
const listeners = new Set<() => void>();

/**
 * Vendor names for the MACs you pass in. Returns a function: give it a MAC, get the vendor
 * (or "Private address" for randomized MACs). The answer is null when the vendor is unknown
 * (or it is not a MAC), and undefined while it is still being looked up.
 */
export function useVendors(
  macs: (string | null | undefined)[],
): (mac: string | null | undefined) => string | null | undefined {
  const [, refresh] = useState(0);
  const key = [
    ...new Set(
      macs.map((mac) => (mac ? macHex(mac) : null)).filter((hex): hex is string => hex !== null),
    ),
  ]
    .sort()
    .join("|");

  useEffect(() => {
    const listener = () => refresh((n) => n + 1);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  useEffect(() => {
    const wanted = (key ? key.split("|") : []).filter(
      (hex) => !cache.has(hex) && !pending.has(hex),
    );
    if (wanted.length === 0) return;
    wanted.forEach((hex) => pending.add(hex));
    void (async () => {
      for (let i = 0; i < wanted.length; i += 200) {
        const batch = wanted.slice(i, i + 200);
        try {
          const found = await lookupVendors({ data: { macs: batch } });
          for (const hex of batch) cache.set(hex, found[hex] ?? null);
        } catch {
          // Leave them unknown; they are tried again the next time the list changes.
        } finally {
          batch.forEach((hex) => pending.delete(hex));
        }
        listeners.forEach((notify) => notify());
      }
    })();
  }, [key]);

  return (mac) => {
    const hex = mac ? macHex(mac) : null;
    if (!hex) return null;
    return cache.has(hex) ? (cache.get(hex) ?? null) : undefined;
  };
}
