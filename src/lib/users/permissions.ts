/**
 * What a role may do, area by area. Each sidebar tab and each admin part of Settings is an area,
 * and a role gives every area one of four levels:
 *
 *   none     the tab is hidden and its data can't be read
 *   view     look only
 *   use      day-to-day work: run scans, buttons and backups, reserve an address
 *   manage   add, change and delete (admin of that area)
 *
 * Not every area has every level: a ping has nothing to "view" without running it, and the audit
 * log has nothing to change. A level an area doesn't have is skipped.
 */

export type Level = "none" | "view" | "use" | "manage";
export const LEVELS: Level[] = ["none", "view", "use", "manage"];
export const LEVEL_NAMES: Record<Level, string> = {
  none: "No access",
  view: "View",
  use: "Use",
  manage: "Admin",
};

export type AreaId =
  | "devices"
  | "ipam"
  | "renewals"
  | "hosts"
  | "subnet"
  | "ping"
  | "find"
  | "portsec"
  | "favorites"
  | "buttons"
  | "backups"
  | "mac"
  | "calc"
  | "users"
  | "signin"
  | "https"
  | "audit"
  | "storage"
  | "updates";

export type Area = {
  id: AreaId;
  label: string;
  group: string;
  /** The levels this area has, lowest first; always starts with "none". */
  levels: Level[];
  /** What each level means here, shown under the slider. */
  help: Partial<Record<Level, string>>;
};

const RUN: Level[] = ["none", "use"];

export const AREAS: Area[] = [
  {
    id: "devices",
    label: "Devices",
    group: "Inventory",
    levels: ["none", "view", "manage"],
    help: {
      view: "See the device list. (Tools that pick switches can always list them.)",
      manage: "Add, edit, move and delete devices, groups and shared logins.",
    },
  },
  {
    id: "ipam",
    label: "IPAM",
    group: "Inventory",
    levels: ["none", "view", "use", "manage"],
    help: {
      view: "See networks, addresses and scan schedules.",
      use: "Also scan networks, run schedules and fill in or reserve addresses.",
      manage: "Also add, edit, import, restore and delete networks and schedules.",
    },
  },
  {
    id: "renewals",
    label: "Certs & Licenses",
    group: "Inventory",
    levels: ["none", "view", "use", "manage"],
    help: {
      view: "See certificates, licenses and when they end.",
      use: "Also check a site's certificate again.",
      manage: "Also add, edit, import and delete them, suppliers and alerts.",
    },
  },
  {
    id: "hosts",
    label: "Host Check",
    group: "Troubleshoot",
    levels: RUN,
    help: { use: "Check hosts and ports." },
  },
  {
    id: "subnet",
    label: "Subnet Scan",
    group: "Troubleshoot",
    levels: RUN,
    help: { use: "Scan subnets." },
  },
  {
    id: "ping",
    label: "Ping & Trace",
    group: "Troubleshoot",
    levels: RUN,
    help: { use: "Ping and trace." },
  },
  {
    id: "find",
    label: "MAC Lookup",
    group: "Switches",
    levels: RUN,
    help: { use: "Find MACs and ports on switches." },
  },
  {
    id: "portsec",
    label: "Port Inspector",
    group: "Switches",
    levels: RUN,
    help: { use: "Check port security on switches." },
  },
  {
    id: "favorites",
    label: "Favourite Ports",
    group: "Switches",
    levels: ["none", "view", "manage"],
    help: { view: "See favourite ports.", manage: "Also add, rename and remove them." },
  },
  {
    id: "buttons",
    label: "Buttons",
    group: "Automate",
    levels: ["none", "view", "use", "manage"],
    help: {
      view: "See buttons and what they did.",
      use: "Also press them.",
      manage: "Also create, edit, arrange and delete buttons.",
    },
  },
  {
    id: "backups",
    label: "Config Backups",
    group: "Automate",
    levels: ["none", "view", "use", "manage"],
    help: {
      view: "See and compare saved configs and jobs.",
      use: "Also back up now and run jobs.",
      manage: "Also create and edit jobs, edit commands and backup settings, and delete backups.",
    },
  },
  {
    id: "mac",
    label: "MAC format",
    group: "Utilities",
    levels: RUN,
    help: { use: "Convert MACs and look up vendors." },
  },
  {
    id: "calc",
    label: "Subnet Calculator",
    group: "Utilities",
    levels: RUN,
    help: { use: "Use the calculator." },
  },
  {
    id: "users",
    label: "Users & roles",
    group: "Settings",
    levels: ["none", "view", "manage"],
    help: {
      none: "Everyone can still change their own password.",
      view: "See the users and roles.",
      manage:
        "Add and remove users, reset passwords, give roles and edit roles, never beyond their own access.",
    },
  },
  {
    id: "signin",
    label: "Sign-in (SSO, LDAP)",
    group: "Settings",
    levels: ["none", "manage"],
    help: {
      manage:
        "Set up single sign-on and the directory. Careful: this decides which groups get which role.",
    },
  },
  {
    id: "https",
    label: "HTTPS",
    group: "Settings",
    levels: ["none", "view", "manage"],
    help: {
      view: "See the certificate in use.",
      manage: "Also create, request, install and remove certificates.",
    },
  },
  {
    id: "audit",
    label: "Audit log",
    group: "Settings",
    levels: ["none", "view"],
    help: { view: "Read and export the audit log." },
  },
  {
    id: "storage",
    label: "Data storage",
    group: "Settings",
    levels: ["none", "view", "manage"],
    help: {
      view: "See where data is kept and for how long.",
      manage: "Also edit where data is kept and for how long.",
    },
  },
  {
    id: "updates",
    label: "Updates & restart",
    group: "Settings",
    levels: ["none", "view", "manage"],
    help: {
      view: "See which version runs here and check for a newer one.",
      manage: "Also install updates, go back to the version before, and restart or stop PortBee.",
    },
  },
];

export const AREA_GROUPS = [...new Set(AREAS.map((area) => area.group))];

export type Permissions = Record<AreaId, Level>;

const rank = (level: Level) => LEVELS.indexOf(level);

export function areaOf(id: AreaId): Area {
  const area = AREAS.find((item) => item.id === id);
  if (!area) throw new Error(`Unknown area ${id}`);
  return area;
}

/** True when `have` reaches `need` in an area. */
export function allows(perms: Permissions, id: AreaId, need: Level): boolean {
  return rank(perms[id] ?? "none") >= rank(need);
}

/** The level an area really gives for `wanted`: the highest it has that is not above it. */
export function fit(id: AreaId, wanted: Level): Level {
  const levels = areaOf(id).levels;
  let out: Level = "none";
  for (const level of levels) if (rank(level) <= rank(wanted)) out = level;
  return out;
}

/** Every area at `level` (or the nearest lower one it has). */
export function everywhere(level: Level): Permissions {
  return Object.fromEntries(AREAS.map((area) => [area.id, fit(area.id, level)])) as Permissions;
}

/** Fills gaps (areas added later) with "none", and fixes levels an area doesn't have. */
export function tidy(perms: Partial<Record<string, unknown>>): Permissions {
  return Object.fromEntries(
    AREAS.map((area) => {
      const raw = perms[area.id];
      return [area.id, LEVELS.includes(raw as Level) ? fit(area.id, raw as Level) : "none"];
    }),
  ) as Permissions;
}

/** True when `mine` reaches at least `theirs` everywhere: no one can hand out more than they have. */
export function covers(mine: Permissions, theirs: Permissions): boolean {
  return AREAS.every((area) => rank(mine[area.id]) >= rank(theirs[area.id]));
}

export const ADMIN_PERMISSIONS: Permissions = everywhere("manage");

/**
 * The built-in read-only role, as it always was: look at everything, run the tools, press buttons
 * and run backup jobs, but change nothing that is saved. Settings that only admins saw stay hidden.
 */
export const VIEWER_PERMISSIONS: Permissions = {
  ...everywhere("view"),
  hosts: "use",
  subnet: "use",
  ping: "use",
  find: "use",
  portsec: "use",
  mac: "use",
  calc: "use",
  buttons: "use",
  backups: "use",
  users: "none",
  signin: "none",
  https: "none",
  audit: "none",
  storage: "none",
  updates: "none",
};

/** A role made in Settings → Roles. */
export type CustomRole = {
  id: string;
  name: string;
  description: string;
  permissions: Permissions;
};

/** Built-in role ids. Anything else is a custom role's id. */
export const BUILTIN_ROLES = ["owner", "admin", "viewer"] as const;
