/**
 * Single sign-on leaves PortBee and comes back to the callback page. The address the person
 * started from is kept for the trip (in this browser tab only) so they land where they were going.
 */
const KEY = "portbee.return-to";

/** A local address worth returning to: a path on this site, never another site, never the callback itself. */
export function safeReturn(value: unknown): string {
  if (typeof value !== "string") return "/";
  // eslint-disable-next-line no-control-regex -- control characters never belong in an address
  if (value.length > 600 || !/^\/(?![/\\])[^\s\u0000-\u001f\\]*$/.test(value)) return "/";
  return value.startsWith("/sso/") || value === "/sso" ? "/" : value;
}

export function rememberReturn(address: string): void {
  try {
    window.sessionStorage.setItem(KEY, address);
  } catch {
    // Storage blocked: sign-in still works, and opens the first tool.
  }
}

export function takeReturn(): string {
  try {
    const value = window.sessionStorage.getItem(KEY);
    window.sessionStorage.removeItem(KEY);
    return safeReturn(value);
  } catch {
    return "/";
  }
}
