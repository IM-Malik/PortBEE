import type { LicenseItem, LicenseKind } from "./types.ts";

/** How close an end date is. Alerts go out once per step. */
export type Level = "expired" | "week" | "month" | "quarter" | "ok";

export const LEVEL_ORDER: Level[] = ["ok", "quarter", "month", "week", "expired"];

const DAY = 86_400_000;

/** Today as YYYY-MM-DD in the local time zone. */
export function today(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * An empty end date means the certificate or license never expires: it gets no alerts, no banner
 * and never shows in "Coming up", and it sorts after everything that does end.
 */
export function neverExpires(expires: string): boolean {
  return !expires;
}

/** Sorts by end date, soonest first, with the ones that never expire last. */
export function byExpiry(a: { expires: string }, b: { expires: string }): number {
  if (neverExpires(a.expires) || neverExpires(b.expires))
    return Number(neverExpires(a.expires)) - Number(neverExpires(b.expires));
  return a.expires.localeCompare(b.expires);
}

/** Words people use in spreadsheets for "no end date". */
const NEVER_WORDS =
  /^(never|never expires?|no expiry|no expiration|no end( date)?|perpetual|permanent|lifetime|unlimited|n\/?a|none|-+|∞)$/i;

/** Whole days from today to the end date: 0 on the last day, negative once it has passed. Infinity: never expires. */
export function daysLeft(expires: string, now = new Date()): number {
  if (neverExpires(expires)) return Number.POSITIVE_INFINITY;
  const end = Date.parse(`${expires}T00:00:00Z`);
  const start = Date.parse(`${today(now)}T00:00:00Z`);
  return Math.round((end - start) / DAY);
}

export function levelFor(days: number): Level {
  if (days < 0) return "expired";
  if (days <= 7) return "week";
  if (days <= 30) return "month";
  if (days <= 90) return "quarter";
  return "ok";
}

export function moreUrgent(a: Level, b: Level): boolean {
  return LEVEL_ORDER.indexOf(a) > LEVEL_ORDER.indexOf(b);
}

/** "in 12 days", "today", "3 days ago". */
export function daysText(days: number): string {
  if (days === Number.POSITIVE_INFINITY) return "Never expires";
  if (days === 0) return "Ends today";
  if (days === 1) return "Tomorrow";
  if (days > 0) return `${days} days left`;
  if (days === -1) return "Ended yesterday";
  return `Ended ${-days} days ago`;
}

export function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** Recognises the webhook from its address. Teams workflow and old connector addresses both count as Teams. */
export function webhookKind(url: string): "teams" | "slack" | "other" {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return "other";
  }
  if (host === "hooks.slack.com") return "slack";
  if (
    host.endsWith(".webhook.office.com") ||
    host.endsWith(".logic.azure.com") ||
    host.endsWith(".powerplatform.com") ||
    host.endsWith(".office.com")
  ) {
    return "teams";
  }
  return "other";
}

// ---------- License import (CSV or Excel rows) ----------

export type ImportField =
  | keyof Pick<
      LicenseItem,
      | "name"
      | "kind"
      | "vendor"
      | "appliesTo"
      | "serial"
      | "contract"
      | "quantity"
      | "starts"
      | "expires"
      | "notes"
    >
  | "company";

const HEADERS: Record<ImportField, string[]> = {
  name: ["product", "name", "license", "licence", "service", "description", "item", "sku"],
  kind: ["type", "kind", "category"],
  vendor: ["vendor", "manufacturer", "brand", "make"],
  appliesTo: ["applies to", "device", "hostname", "host", "site", "system", "covers", "asset"],
  serial: ["serial", "serial number", "serial no", "sn", "s/n", "serials"],
  contract: [
    "contract",
    "contract number",
    "contract no",
    "license number",
    "licence number",
    "agreement",
    "registration",
    "reference",
  ],
  quantity: ["quantity", "qty", "seats", "count"],
  starts: ["start", "start date", "starts", "begin", "valid from", "from"],
  expires: [
    "end",
    "end date",
    "expires",
    "expiry",
    "expiration",
    "expiry date",
    "expiration date",
    "valid until",
    "until",
    "renewal date",
    "due",
  ],
  company: ["renew with", "reseller", "partner", "supplier", "company", "distributor"],
  notes: ["notes", "note", "comment", "comments", "remarks"],
};

function simple(text: string): string {
  return text
    .toLowerCase()
    .replace(/[_\-.#:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Which column holds which field, from the header row. Exact names first, then partial matches. */
export function mapHeaders(header: string[]): Partial<Record<ImportField, number>> {
  const cells = header.map(simple);
  const found: Partial<Record<ImportField, number>> = {};
  const used = new Set<number>();
  for (const exact of [true, false]) {
    for (const field of Object.keys(HEADERS) as ImportField[]) {
      if (found[field] !== undefined) continue;
      const index = cells.findIndex(
        (cell, i) =>
          !used.has(i) &&
          cell !== "" &&
          HEADERS[field].some((name) =>
            exact ? cell === name : cell.includes(name) && name.length > 3,
          ),
      );
      if (index >= 0) {
        found[field] = index;
        used.add(index);
      }
    }
  }
  return found;
}

export type DateOrder = "dmy" | "mdy";

/** Looks at every date in a column: a first number over 12 means day first, a second over 12 means month first. */
export function guessDateOrder(values: string[]): DateOrder | null {
  let dmy = false;
  let mdy = false;
  for (const value of values) {
    const match = value.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
    if (!match) continue;
    if (Number(match[1]) > 12) dmy = true;
    if (Number(match[2]) > 12) mdy = true;
  }
  if (dmy && !mdy) return "dmy";
  if (mdy && !dmy) return "mdy";
  return null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function iso(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  const value = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return isDate(value) ? value : null;
}

/** Reads a date the way spreadsheets write them. Returns YYYY-MM-DD or null. */
export function readDate(raw: string, order: DateOrder = "dmy"): string | null {
  const value = raw.trim();
  if (!value) return null;
  // Excel's day number (days since 1899-12-30), when the cell was read as a number.
  if (/^\d{5}(\.\d+)?$/.test(value)) {
    const serial = Math.floor(Number(value));
    const date = new Date(Date.UTC(1899, 11, 30) + serial * DAY);
    return date.toISOString().slice(0, 10);
  }
  let match = value.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})/);
  if (match) return iso(Number(match[1]), Number(match[2]), Number(match[3]));
  match = value.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
  if (match) {
    const [a, b, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
    return order === "dmy" ? iso(y, b, a) : iso(y, a, b);
  }
  // 12-Mar-2027, 12 March 2027, Mar 12 2027, March 12, 2027
  match = value.match(/^(\d{1,2})[\s/-]+([a-z]{3,})[\s/,-]+(\d{2,4})$/i);
  if (match) {
    const month = MONTHS.indexOf(match[2].slice(0, 3).toLowerCase());
    return month < 0 ? null : iso(Number(match[3]), month + 1, Number(match[1]));
  }
  match = value.match(/^([a-z]{3,})[\s/-]+(\d{1,2})(?:st|nd|rd|th)?[\s,/-]+(\d{2,4})$/i);
  if (match) {
    const month = MONTHS.indexOf(match[1].slice(0, 3).toLowerCase());
    return month < 0 ? null : iso(Number(match[3]), month + 1, Number(match[2]));
  }
  return null;
}

export function readKind(raw: string, fallback: LicenseKind): LicenseKind {
  const value = raw.toLowerCase();
  if (/support|care|smartnet|smart net|maintenance|warranty|contract|tac/.test(value))
    return "support";
  if (/subscri|saas|cloud|annual/.test(value)) return "subscription";
  if (/hardware|\bhw\b|appliance|device|feature/.test(value)) return "hardware";
  if (/software|\bsw\b|perpetual/.test(value)) return "software";
  return fallback;
}

export type ImportRow = {
  /** 1-based row number in the file, for messages. */
  line: number;
  item: Omit<LicenseItem, "id" | "updated" | "companyId"> & { company: string };
  problem: string | null;
};

/** Turns spreadsheet rows (first row = headers) into licenses, with a reason for each row that can't be used. */
export function readLicenseRows(
  rows: string[][],
  options: { order?: DateOrder; kind?: LicenseKind } = {},
): {
  rows: ImportRow[];
  columns: Partial<Record<ImportField, number>>;
  order: DateOrder;
  orderGuessed: boolean;
} {
  const [header = [], ...body] = rows;
  const columns = mapHeaders(header);
  const cell = (row: string[], field: ImportField) =>
    columns[field] === undefined ? "" : (row[columns[field]!] ?? "").trim();
  const dates = body.flatMap((row) => [cell(row, "expires"), cell(row, "starts")]);
  const guessed = guessDateOrder(dates);
  const order = options.order ?? guessed ?? "dmy";
  const out: ImportRow[] = [];
  body.forEach((row, index) => {
    if (row.every((value) => !value.trim())) return;
    const name = cell(row, "name");
    const expiresRaw = cell(row, "expires");
    // "Never", "perpetual" … : no end date.
    const never = NEVER_WORDS.test(expiresRaw.trim());
    const expires = never ? "" : readDate(expiresRaw, order);
    const startsRaw = cell(row, "starts");
    const starts = startsRaw ? readDate(startsRaw, order) : "";
    let problem: string | null = null;
    if (!name) problem = "No product name";
    else if (!expiresRaw) problem = "No end date";
    else if (expires === null)
      problem = `Can't read the end date "${expiresRaw}" (write "Never" for one that doesn't expire)`;
    out.push({
      line: index + 2,
      item: {
        name: name.slice(0, 120),
        kind: readKind(cell(row, "kind") || name, options.kind ?? "support"),
        vendor: cell(row, "vendor").slice(0, 80),
        appliesTo: cell(row, "appliesTo").slice(0, 200),
        serial: cell(row, "serial").slice(0, 400),
        contract: cell(row, "contract").slice(0, 120),
        quantity: cell(row, "quantity").slice(0, 40),
        starts: starts ?? "",
        expires: expires ?? "",
        notes: cell(row, "notes").slice(0, 1000),
        company: cell(row, "company").slice(0, 120),
      },
      problem,
    });
  });
  return {
    rows: out,
    columns,
    order,
    orderGuessed: options.order === undefined && guessed !== null,
  };
}

/** Splits CSV text into rows. Handles quotes, doubled quotes, commas or semicolons, and line breaks in quotes. */
export function parseCsv(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, "");
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? "";
  const sep =
    (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0)
      ? ";"
      : firstLine.includes("\t") && !firstLine.includes(",")
        ? "\t"
        : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === sep) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function csvCell(value: string): string {
  // A leading = + - @ would run as a formula in a spreadsheet (audit S-27).
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export const IMPORT_TEMPLATE =
  "Product,Type,Vendor,Applies to,Serial,Contract,Quantity,Start,End,Renew with,Notes\n" +
  "FortiCare 24x7,Support contract,Fortinet,HQ firewall,FG100FTK00000000,,1,2025-11-01,2026-10-31,Example Reseller,\n";

/** The site-wide banner: on by default, for what has expired or ends within `days`. */
export type BannerSettings = { on: boolean; days: number };
export const DEFAULT_BANNER: BannerSettings = { on: true, days: 30 };
export const BANNER_DAY_CHOICES = [7, 14, 30, 60, 90] as const;

export type NoticeItem = {
  id: string;
  kind: "certificate" | "license";
  name: string;
  expires: string;
  days: number;
};

/** What the banner says: counts for everyone; the items themselves only for people allowed to see them. */
export type RenewalNotice = {
  expired: { certificates: number; licenses: number };
  soon: { certificates: number; licenses: number };
  /** Days to the nearest end date still ahead (null: everything in the notice has expired). */
  nearest: number | null;
  /** Within this many days. */
  days: number;
  /** Changes whenever what the notice is about changes, so a dismissed one comes back. */
  key: string;
  /** Names and dates; empty for people without access to Certs & Licenses. */
  items: NoticeItem[];
};

export function renewalNotice(
  certs: { id: string; name: string; expires: string }[],
  licenses: { id: string; name: string; expires: string }[],
  settings: BannerSettings,
  now = new Date(),
): RenewalNotice | null {
  if (!settings.on) return null;
  const items: NoticeItem[] = [
    ...certs.map((item) => ({ ...item, kind: "certificate" as const })),
    ...licenses.map((item) => ({ ...item, kind: "license" as const })),
  ]
    .filter((item) => isDate(item.expires))
    .map((item) => ({
      id: item.id,
      kind: item.kind,
      name: item.name,
      expires: item.expires,
      days: daysLeft(item.expires, now),
    }))
    .filter((item) => item.days <= settings.days)
    .sort((a, b) => a.days - b.days);
  if (!items.length) return null;
  const count = (list: NoticeItem[], kind: NoticeItem["kind"]) =>
    list.filter((item) => item.kind === kind).length;
  const expired = items.filter((item) => item.days < 0);
  const soon = items.filter((item) => item.days >= 0);
  // Steps, not exact days: the key changes when something crosses 30, 7 or its end, not every day.
  const key = items.map((item) => `${item.id}:${item.expires}:${levelFor(item.days)}`).join("|");
  return {
    expired: { certificates: count(expired, "certificate"), licenses: count(expired, "license") },
    soon: { certificates: count(soon, "certificate"), licenses: count(soon, "license") },
    nearest: soon.length ? soon[0].days : null,
    days: settings.days,
    key,
    items,
  };
}
