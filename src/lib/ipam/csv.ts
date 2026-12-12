import { parseCidr } from "./cidr.ts";
import { ipOrder, rollup } from "./stats.ts";
import type { IpamNet } from "./types.ts";

export type ImportRow = {
  line: number;
  cidr: string;
  name: string;
  vlan: string;
  error: string | null;
};

const CIDR_HEADERS = ["network", "cidr", "subnet", "net", "prefix", "address"];
const NAME_HEADERS = ["name", "description", "desc", "label"];
const VLAN_HEADERS = ["vlan", "vlan id", "vlan_id", "vlanid", "vid"];

/** Split one line into fields. Handles "quoted, fields" for comma, semicolon and tab. */
function splitFields(line: string, delimiter: string): string[] {
  const fields: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        current += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      fields.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  fields.push(current.trim());
  return fields;
}

/** How many times a delimiter appears outside "quotes". */
function countOutsideQuotes(line: string, delimiter: string): number {
  let quoted = false;
  let count = 0;
  for (const char of line) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && char === delimiter) count++;
  }
  return count;
}

function fieldsOf(line: string): string[] {
  // Pick the separator that really separates fields, not one that only shows up inside a quoted name.
  let best = "";
  let bestCount = 0;
  for (const delimiter of ["\t", ",", ";"]) {
    const count = countOutsideQuotes(line, delimiter);
    if (count > bestCount) {
      best = delimiter;
      bestCount = count;
    }
  }
  if (best) return splitFields(line, best);
  // Plain spaces: "10.0.0.0/24 Servers 30" means network, name, VLAN.
  const tokens = line.split(/\s+/).filter(Boolean);
  if (tokens.length <= 1) return tokens;
  const last = tokens[tokens.length - 1];
  const lastNumber = /^\d{1,4}$/.test(last) ? Number(last) : null;
  if (lastNumber !== null && lastNumber >= 1 && lastNumber <= 4094) {
    return [tokens[0], tokens.slice(1, -1).join(" "), last];
  }
  return [tokens[0], tokens.slice(1).join(" "), ""];
}

/** Turn pasted text or a CSV file into rows ready to import, each with its own error if it is not usable. */
export function parseNetworkList(text: string): ImportRow[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const rows: ImportRow[] = [];
  const seen = new Set<string>();
  let cidrAt = 0;
  let nameAt = 1;
  let vlanAt = 2;
  let sawFirst = false;

  lines.forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const fields = fieldsOf(line);

    if (!sawFirst) {
      sawFirst = true;
      const names = fields.map((field) => field.toLowerCase());
      if (
        CIDR_HEADERS.includes(names[0] ?? "") ||
        names.some((name) => CIDR_HEADERS.includes(name))
      ) {
        const find = (wanted: string[], fallback: number) => {
          const at = names.findIndex((name) => wanted.includes(name));
          return at === -1 ? fallback : at;
        };
        cidrAt = find(CIDR_HEADERS, 0);
        nameAt = find(NAME_HEADERS, cidrAt === 1 ? 2 : 1);
        vlanAt = find(VLAN_HEADERS, 2);
        return; // header row
      }
    }

    const rawCidr = (fields[cidrAt] ?? "").trim();
    let name = (fields[nameAt] ?? "").trim();
    const vlan = (fields[vlanAt] ?? "").trim().replace(/^vlan\s*/i, "");
    if (/^'[=+\-@]/.test(name)) name = name.slice(1); // undo the spreadsheet-safety quote added on export

    let error: string | null = null;
    let cidr = rawCidr;
    if (!rawCidr) {
      error = "Missing network";
    } else {
      const parsed = parseCidr(rawCidr);
      if ("error" in parsed) error = parsed.error;
      else cidr = parsed.cidr;
    }
    if (!error && name.length > 80) error = "Name is longer than 80 characters";
    if (!error && vlan.length > 16) error = "VLAN is too long";
    if (!error && seen.has(cidr)) error = "Listed more than once";
    if (!error) seen.add(cidr);

    rows.push({ line: index + 1, cidr, name, vlan, error });
  });

  return rows;
}

function csvField(value: string): string {
  const escaped = value.replace(/"/g, '""');
  return /[",;\t\r\n]/.test(value) ? `"${escaped}"` : escaped;
}

/** A leading = + - @ can run as a formula when a spreadsheet opens the file, so quote it. */
function spreadsheetSafe(value: string): string {
  return /^[=+\-@]/.test(value) ? `'${value}` : value;
}

function toCsv(rows: string[][]): string {
  return rows.map((row) => row.map(csvField).join(",")).join("\r\n") + "\r\n";
}

export function networksToCsv(nets: IpamNet[]): string {
  const byId = new Map(nets.map((net) => [net.id, net]));
  const sorted = [...nets].sort((a, b) => {
    const left = parseCidr(a.cidr);
    const right = parseCidr(b.cidr);
    if ("error" in left || "error" in right) return a.cidr.localeCompare(b.cidr);
    return left.start - right.start || left.prefix - right.prefix;
  });
  const rows: string[][] = [["network", "name", "vlan", "parent", "used", "total", "last_scan"]];
  for (const net of sorted) {
    const counts = rollup(net, nets);
    rows.push([
      net.cidr,
      spreadsheetSafe(net.name),
      net.vlan,
      net.parentId ? (byId.get(net.parentId)?.cidr ?? "") : "",
      String(counts.used),
      String(counts.total),
      net.scannedAt ?? "",
    ]);
  }
  return toCsv(rows);
}

export function hostsToCsv(net: IpamNet): string {
  const hosts = new Map((net.hosts ?? []).map((host) => [host.ip, host]));
  const notes = net.addresses ?? {};
  const ips = [...new Set([...hosts.keys(), ...Object.keys(notes)])].sort(
    (a, b) => ipOrder(a) - ipOrder(b),
  );
  const rows: string[][] = [["ip", "status", "hostname", "mac", "last_seen", "reserved", "note"]];
  for (const ip of ips) {
    const host = hosts.get(ip);
    const entry = notes[ip];
    rows.push([
      ip,
      host ? host.status : entry?.reserved ? "reserved" : "",
      host?.hostname ?? "",
      host?.mac ?? "",
      host ? (host.lastUpAt ?? (host.status === "up" ? host.seenAt : "")) : "",
      entry?.reserved ? "yes" : "",
      spreadsheetSafe(entry?.note ?? ""),
    ]);
  }
  return toCsv(rows);
}
