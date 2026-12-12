export type PingSample = {
  ok: boolean;
  ms: number | null;
  ttl: number | null;
  /** The address that answered. For a "TTL expired" reply this is the router that dropped the packet. */
  from: string | null;
  note: string | null;
};

export type TraceHop = {
  hop: number;
  address: string | null;
  /** Round-trip times in ms, one per probe that was answered. */
  times: number[];
  /** Probes that got no answer. */
  lost: number;
  avgMs: number | null;
  name?: string | null;
};

const IPV4 = "\\d{1,3}(?:\\.\\d{1,3}){3}";

function toMs(text: string, lessThan: boolean): number {
  const value = Number(text.replace(",", "."));
  return lessThan ? Math.min(value, 0.5) : value;
}

/** Read the output of one `ping` (Linux, macOS or Windows). */
export function parsePingOutput(text: string): PingSample {
  const from =
    text.match(
      new RegExp(`(?:reply from|bytes from)\\s+(?:[^\\s(]+\\s+\\()?(${IPV4})`, "i"),
    )?.[1] ?? null;
  const ttl = text.match(/ttl[=:]\s*(\d+)/i);
  const time = text.match(/(<)?\s*=?\s*(\d+(?:[.,]\d+)?)\s*ms\b/i);
  // Prefer the "time=12.3 ms" / "time<1ms" part of the reply line over the summary lines.
  const reply = text.match(/[a-zäöüéèàùíóúñ]+\s*([=<])\s*(\d+(?:[.,]\d+)?)\s*ms\b/i);

  // Don't fragment, and the packet is bigger than the path allows (Linux, macOS, Windows wording).
  const tooBig = text.match(
    /message too long(?:, mtu[= ](\d+))?|frag(?:mentation)? needed and DF set(?: \(mtu (\d+)\))?|needs to be fragmented but DF set/i,
  );
  if (tooBig) {
    const mtu = tooBig[1] ?? tooBig[2];
    return {
      ok: false,
      ms: null,
      ttl: null,
      from,
      note: mtu ? `Too big without fragmenting (MTU ${mtu})` : "Too big without fragmenting",
    };
  }
  const failure = text.match(
    /(destination (?:host|net(?:work)?|port|protocol) unreachable|ttl expired|time to live exceeded|request timed out|timed out|100(?:[.,]0)?% (?:packet )?loss|general failure|transmit failed)/i,
  );
  if (failure) {
    const label = failure[1].toLowerCase();
    const note = /ttl expired|time to live/.test(label)
      ? "TTL expired"
      : /unreachable/.test(label)
        ? "Destination unreachable"
        : /timed out|loss/.test(label)
          ? "No reply"
          : "Send failed";
    return { ok: false, ms: null, ttl: null, from, note };
  }
  if (!ttl && !reply) return { ok: false, ms: null, ttl: null, from, note: "No reply" };

  const ms = reply
    ? toMs(reply[2], reply[1] === "<")
    : time
      ? toMs(time[2], time[1] === "<")
      : null;
  return { ok: true, ms, ttl: ttl ? Number(ttl[1]) : null, from, note: null };
}

/**
 * Read one line of `traceroute` or `tracert` output. Returns null for headers and other lines.
 *  Linux/macOS:  " 3  10.0.0.1  1.2 ms  1.4 ms"   or   " 4  * * *"
 *  Windows:      "  3    12 ms    11 ms    12 ms  10.0.0.1"   or   "  4     *   *   *   Request timed out."
 */
export function parseTraceLine(line: string): TraceHop | null {
  const match = line.match(/^\s*(\d{1,3})\s+(\S.*)$/);
  if (!match) return null;
  const hop = Number(match[1]);
  if (hop < 1 || hop > 255) return null;
  const rest = match[2];

  const times = [...rest.matchAll(/(<)?\s*(\d+(?:[.,]\d+)?)\s*ms\b/gi)].map((m) =>
    toMs(m[2], m[1] === "<"),
  );
  const stars = (rest.match(/\*/g) ?? []).length;
  if (times.length === 0 && stars === 0) return null;

  // "name [10.0.0.1]" and "name (10.0.0.1)" show the address in brackets; otherwise the first address wins.
  const bracketed = rest.match(new RegExp(`[\\[(](${IPV4})[\\])]`));
  const address = bracketed?.[1] ?? rest.match(new RegExp(IPV4))?.[0] ?? null;

  const avgMs = times.length ? times.reduce((sum, value) => sum + value, 0) / times.length : null;
  return { hop, address, times, lost: stars, avgMs, name: null };
}
