/**
 * The text to show for an error. Messages from the PortBee server are written for people and pass
 * through; what the browser or the code says on its own ("Failed to fetch", "Cannot read properties
 * of undefined", a list of validation codes) becomes a plain sentence with what to do next.
 */
export function friendlyError(
  err: unknown,
  fallback = "Could not complete that. Try again.",
): string {
  const text =
    err instanceof Error ? err.message.trim() : typeof err === "string" ? err.trim() : "";
  if (!text) return fallback;
  if (/failed to fetch|networkerror|load failed|network request failed|fetch failed/i.test(text)) {
    return "Can't reach the PortBee server. Check your connection, then try again.";
  }
  if (
    /^\s*[[{]/.test(text) ||
    /^(TypeError|ReferenceError|SyntaxError)\b|cannot read propert|is not a function|is not defined|unexpected token|undefined is not/i.test(
      text,
    )
  ) {
    return `${fallback.replace(/\.$/, "")}. Reload the page and try again; if it keeps happening, tell your PortBee admin.`;
  }
  if (/^HTTP(Error)? ?\d{3}\b|status code \d{3}/i.test(text)) {
    return "The PortBee server didn't answer properly. Try again in a moment; if it keeps happening, it may be restarting.";
  }
  return text;
}
