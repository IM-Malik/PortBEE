/**
 * How the address's query string is read and written. Values are plain text, so a network stays
 * readable (?net=10.1.4.0/22) and digits are never turned into numbers or wrapped in quotes.
 */
const RESERVED = new Set(["__proto__", "constructor", "prototype"]);

export function parseQuery(search: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of new URLSearchParams(
    search.startsWith("?") ? search.slice(1) : search,
  )) {
    // The first of a repeated name wins.
    if (!RESERVED.has(key) && !Object.prototype.hasOwnProperty.call(out, key)) out[key] = value;
  }
  return out;
}

export function stringifyQuery(search: Record<string, unknown>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (value === undefined || value === null || value === "") continue;
    query.set(key, String(value));
  }
  // Slashes, colons and commas are fine in a query string and much easier to read.
  const text = query.toString().replace(/%2F/gi, "/").replace(/%3A/gi, ":").replace(/%2C/gi, ",");
  return text ? `?${text}` : "";
}
