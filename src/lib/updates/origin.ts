/**
 * Whether a request came from one of PortBee's own pages (audit S-13). The upload route isn't a
 * server function, so the framework's cross-site check doesn't cover it: another page on the same
 * server (another port, another app) could otherwise send a file with the owner's cookie.
 */
export function fromOwnPage(headers: Headers): boolean {
  const site = headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  const origin = headers.get("origin");
  const host = headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false; // "null" or garbage: not PortBee's own page
  }
}
