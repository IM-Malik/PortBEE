export type ParsedHost = {
  hostname: string;
  port: number | null;
};

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const IPV6 = /^(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}$/i;

export function isIPv4(value: string): boolean {
  return IPV4.test(value);
}

export function isIPv6(value: string): boolean {
  return value.includes(":") && IPV6.test(value);
}

export function isIpAddress(value: string): boolean {
  return isIPv4(value) || isIPv6(value);
}

export function parseHostLine(line: string): ParsedHost | null {
  let raw = line.trim();
  if (!raw || raw.startsWith("#")) return null;

  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      raw = url.hostname + (url.port ? `:${url.port}` : "");
    } catch {
      return null;
    }
  }

  const withoutPath = raw.split("/")[0]?.trim() ?? "";
  if (!withoutPath) return null;

  const bracketed = withoutPath.match(/^\[([^\]]+)\](?::(\d{1,5}))?$/);
  if (bracketed?.[1]) {
    const port = parsePort(bracketed[2]);
    return { hostname: stripDot(bracketed[1]), port };
  }

  const colon = withoutPath.lastIndexOf(":");
  if (colon > 0 && !isIPv6(withoutPath)) {
    const maybePort = withoutPath.slice(colon + 1);
    const host = withoutPath.slice(0, colon);
    if (/^\d{1,5}$/.test(maybePort) && host.length > 0) {
      const port = parsePort(maybePort);
      if (port !== null) return { hostname: stripDot(host), port };
    }
  }

  const hostname = stripDot(withoutPath);
  if (!hostname || hostname.length > 253) return null;
  return { hostname, port: null };
}

export function parseHostList(text: string): ParsedHost[] {
  const seen = new Set<string>();
  const out: ParsedHost[] = [];
  for (const line of text.split(/\r?\n/)) {
    const parsed = parseHostLine(line);
    if (!parsed) continue;
    const key = `${parsed.hostname.toLowerCase()}:${parsed.port ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(parsed);
  }
  return out;
}

function parsePort(value: string | undefined): number | null {
  if (!value) return null;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return port;
}

function stripDot(value: string): string {
  return value.replace(/\.+$/, "");
}
