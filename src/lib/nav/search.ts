/**
 * Where the user is in PortBee, kept in the address bar so the browser's Back and Forward
 * buttons, reloads and shared links all land on the same place:
 *
 *   /                                   Host Check (the first tool)
 *   /?tool=ipam                         a tool
 *   /?tool=ipam&net=10.1.4.0/22         a tool, and what is open inside it (here, a network)
 *   /?tool=backups&tab=browse&device=10.0.0.1&version=2026-11-24T02-00-00
 *   /?tool=portsec&view=diagram&states=err,violations
 *   /?tool=ipam&settings=audit          Settings over that tool ("Back to IPAM" returns to it)
 *   /?settings=roles&role=helpdesk      a Settings section, and what is open inside it
 *
 * Only places are kept here: which tab, view, filter or item is open. What someone has typed
 * (host lists, search boxes, form fields) stays in the page. Anything unknown in the address is
 * ignored, so an old or hand-typed link never breaks the page.
 */
export const TOOL_IDS = [
  "devices",
  "hosts",
  "subnet",
  "ping",
  "find",
  "mac",
  "portsec",
  "favorites",
  "ipam",
  "calc",
  "backups",
  "renewals",
  "buttons",
] as const;
export type ToolTab = (typeof TOOL_IDS)[number];

/** The tool shown when the address names none. */
export const DEFAULT_TOOL: ToolTab = "hosts";

export const SETTINGS_IDS = [
  "users",
  "roles",
  "signin",
  "https",
  "license",
  "updates",
  "audit",
  "retention",
  "appearance",
] as const;
export type SettingsSection = (typeof SETTINGS_IDS)[number];

/** What a parameter may hold: one of a list, or any short text (checked by whoever reads it). */
type Spec = readonly string[] | "text";

/** Open inside each tool. The same name (tab, view…) can mean different things in different tools. */
export const TOOL_PARAMS: Partial<Record<ToolTab, Record<string, Spec>>> = {
  backups: {
    tab: ["status", "jobs", "browse", "settings"],
    // Browse: a device's address and one of its saved backups.
    device: "text",
    version: "text",
    // Settings → Backup commands: which vendor's commands are shown.
    vendor: "text",
  },
  portsec: {
    view: ["table", "diagram"],
    scope: ["all", "secured"],
    // Port states being shown, comma-separated: up,down,admin,err,other,violations.
    states: "text",
  },
  ipam: {
    // The network (by its CIDR) and, inside it, an address.
    net: "text",
    ip: "text",
    view: ["import"],
    schedules: ["open"],
  },
  renewals: {
    tab: ["certs", "licenses", "companies", "alerts"],
    // The "ending soon" chip being filtered on.
    ending: ["expired", "week", "month", "quarter"],
  },
  ping: { mode: ["ping", "trace"] },
};

/** Open inside each Settings section. */
export const SETTINGS_PARAMS: Partial<Record<SettingsSection, Record<string, Spec>>> = {
  roles: { role: "text" },
  https: { way: ["selfsigned", "ca", "files"] },
};

export type Params = Record<string, string>;

/** Every parameter name any place may use, so a dropped one can be named as undefined (see validateSearch). */
export const PARAM_KEYS: string[] = [
  ...new Set(
    [...Object.values(TOOL_PARAMS), ...Object.values(SETTINGS_PARAMS)].flatMap((spec) =>
      Object.keys(spec ?? {}),
    ),
  ),
];

export type AppSearch = { tool?: ToolTab; settings?: SettingsSection } & {
  [key: string]: string | undefined;
};

const MAX_TEXT = 200;

const oneOf = <T extends string>(list: readonly T[], value: unknown): T | undefined =>
  typeof value === "string" ? list.find((item) => item === value) : undefined;

/** A short, plain text value; numbers (an address or id written as digits) count as text. */
function text(value: unknown): string | undefined {
  const raw = typeof value === "number" || typeof value === "boolean" ? String(value) : value;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  // eslint-disable-next-line no-control-regex -- control characters never belong in a link
  return trimmed && trimmed.length <= MAX_TEXT && !/[\u0000-\u001f\u007f]/.test(trimmed)
    ? trimmed
    : undefined;
}

/** The parameters a place accepts, with the ones that are unknown or not allowed dropped. */
function accept(spec: Record<string, Spec> | undefined, raw: Record<string, unknown>): Params {
  const out: Params = {};
  for (const [key, allowed] of Object.entries(spec ?? {})) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
    const value = allowed === "text" ? text(raw[key]) : oneOf(allowed, raw[key]);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

const specOf = (tool: ToolTab, settings: SettingsSection | null | undefined) =>
  settings ? SETTINGS_PARAMS[settings] : TOOL_PARAMS[tool];

/** What the address says, with anything unknown dropped. */
export function parseSearch(raw: Record<string, unknown>): AppSearch {
  const tool = oneOf(TOOL_IDS, raw.tool);
  const settings = oneOf(SETTINGS_IDS, raw.settings);
  return {
    ...(tool ? { tool } : {}),
    ...(settings ? { settings } : {}),
    ...accept(specOf(tool ?? DEFAULT_TOOL, settings), raw),
  };
}

/**
 * The address for a place. The first tool is the bare address, no Settings section is left out,
 * and only the parameters that place accepts are kept.
 */
export function searchFor(
  tool: ToolTab,
  settings?: SettingsSection | null,
  params?: Record<string, string | undefined>,
): AppSearch {
  return {
    ...(tool !== DEFAULT_TOOL ? { tool } : {}),
    ...(settings ? { settings } : {}),
    ...accept(specOf(tool, settings), params ?? {}),
  };
}

/** The parameters of the place an address names (not the tool or Settings section itself). */
export function paramsOf(search: AppSearch): Params {
  const { tool, settings, ...rest } = search;
  return accept(specOf(tool ?? DEFAULT_TOOL, settings), rest);
}

/** The name of a place, for remembering what was open in it: a tool id, or "settings:<section>". */
export const placeOf = (tool: ToolTab, settings?: SettingsSection | null): string =>
  settings ? `settings:${settings}` : tool;

/**
 * For the route's validateSearch. The router merges what this returns over the raw address, so a
 * value that is dropped has to be returned as an explicit undefined, or the raw one would stay.
 */
export function validateSearch(raw: Record<string, unknown>): AppSearch {
  const parsed = parseSearch(raw);
  const out: AppSearch = { tool: parsed.tool, settings: parsed.settings };
  for (const key of PARAM_KEYS) out[key] = parsed[key];
  return out;
}
