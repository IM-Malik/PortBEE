/**
 * Vendor profiles: everything PortBee needs to know about a kind of device.
 *
 * A device in the shared list is "name IP vendor" (the vendor word is optional; Cisco is the
 * default, so older lists keep working). Each profile says which tools work with that vendor and
 * how its config backup runs: the commands, how paging is turned off, which command is the config,
 * and what a refusal looks like.
 *
 * Adding a vendor for config backups is just a profile here. The other tools also need code that
 * reads that vendor's output; today that code exists for Cisco only (macfind/search.server.ts,
 * portsec/scan.server.ts, probe/switch-arp.server.ts), and each tool skips devices whose profile
 * says it is not supported. This file is shared with the browser, so it holds no server code.
 */

export type VendorId = "cisco" | "fortigate" | "aruba-wlc" | "other";

export type DeviceKind = "switch" | "firewall" | "wireless controller" | "device";

/** The tools that read from devices in the shared list. */
export type Tool = "macLookup" | "portSecurity" | "arp" | "configBackup";

export type BackupSpec = {
  /** The commands a new install starts with. */
  defaultCommands: string[];
  /** Sent first, before the commands (paging off). Not shown as part of the backup. */
  before: string[];
  /** Sent after the commands (paging back on). */
  after: string[];
  /** Ends the session. */
  exit: string[];
  /**
   * Send each command only after the prompt is back. Needed where output pages: a pager takes the
   * next key pressed, so commands typed ahead would be eaten.
   */
  oneAtATime: boolean;
  /** Commands a backup may run: only ones that read. */
  allowed: RegExp;
  /** The same rule in words, for error messages. */
  allowedText: string;
  /** The command(s) whose output is the configuration. A copy is marked "changed" when they differ from the copy before. */
  configCommand: RegExp;
  /** Output of the config command that means the account may not read it. */
  refused: RegExp;
  /** What to tell the person when the config command was refused. */
  refusedHelp: string;
  /** Lines that change on every save without a real change (timestamps, counters). */
  noise: RegExp[];
  /** Rewrites a line before comparing, so values that change every time (random-salted secrets) do not count. */
  normalize?: (line: string) => string;
};

export type VendorProfile = {
  id: VendorId;
  /** Full name, e.g. "Cisco IOS / IOS-XE". */
  name: string;
  /** Short label for badges, e.g. "Cisco". */
  short: string;
  kind: DeviceKind;
  /** Other words accepted in the device list for this vendor. */
  aliases: string[];
  /** What the tools can do with this vendor. */
  tools: Record<Tool, boolean>;
  /** "tested" on real devices, or "beta" (built from documentation and recorded output). */
  status: "tested" | "beta";
  backup: BackupSpec;
};

const CISCO_CONFIG =
  /^(sh|sho|show)\s+(run|runn|runni|runnin|running|running-|running-c\S*|start|startu\S*)\b|^more\s+(system:)?running-config|^more\s+(nvram:)?startup-config/i;

const cisco: VendorProfile = {
  id: "cisco",
  name: "Cisco IOS / IOS-XE",
  short: "Cisco",
  kind: "switch",
  aliases: ["ios", "ios-xe", "iosxe", "catalyst"],
  tools: { macLookup: true, portSecurity: true, arp: true, configBackup: true },
  status: "tested",
  backup: {
    defaultCommands: [
      "sh clock",
      "sh run",
      "sh version",
      "sh inventory",
      "sh environment all",
      "sh ip int br",
      "sh int status",
      "sh int desc",
      "sh int trunk",
      "sh cdp nei detail",
      "sh logg",
    ],
    before: ["terminal length 0"],
    after: ["terminal length 25"],
    exit: ["exit"],
    oneAtATime: false,
    allowed: /^(sh|sho|show|more|dir)\s+\S/i,
    allowedText: "show (or sh), more or dir",
    configCommand: CISCO_CONFIG,
    refused: /^\s*% ?(Invalid input|Authorization failed)|Command authorization failed/im,
    refusedHelp: "The account needs privilege level 15 (or a role that allows it).",
    noise: [
      /^! Last configuration change/i,
      /^! NVRAM config last updated/i,
      /^Current configuration : /i,
      /^ntp clock-period /i,
      /uptime is /i,
      /^System returned to ROM/i,
      /^Uptime for this control processor/i,
    ],
  },
};

const fortigate: VendorProfile = {
  id: "fortigate",
  name: "Fortinet FortiGate (FortiOS)",
  short: "FortiGate",
  kind: "firewall",
  aliases: ["fortinet", "fortios", "fgt"],
  tools: { macLookup: false, portSecurity: false, arp: false, configBackup: true },
  status: "beta",
  backup: {
    defaultCommands: [
      "get system status",
      "show",
      "get system performance status",
      "get system interface physical",
      "get router info routing-table all",
      "get system arp",
      "get system ha status",
    ],
    // FortiOS has no per-session "terminal length". Turning paging off means changing the config
    // (config system console), which a backup must never do, so PortBee answers "--More--" instead.
    before: [],
    after: [],
    exit: ["exit"],
    oneAtATime: true,
    allowed: /^(show|get)(\s+\S.*)?$/i,
    allowedText: "show or get",
    configCommand: /^show(\s+full-configuration)?(\s*\|.*)?$/i,
    refused: /^\s*(Command fail|Unknown action|Permission denied|command parse error)/im,
    refusedHelp:
      "Use an administrator whose profile can read the whole configuration (for example super_admin_readonly).",
    noise: [
      /^#config-version=/i,
      /^#conf_file_ver=/i,
      /^#buildno=/i,
      /^#global_vdom=/i,
      /^#private-encryption-key=/i,
    ],
    // FortiOS encrypts stored secrets with a random salt each time the config is shown.
    normalize: (line) => line.replace(/\b(ENC)\s+\S+/g, "$1 <secret>"),
  },
};

const arubaWlc: VendorProfile = {
  id: "aruba-wlc",
  name: "Aruba Mobility Controller (ArubaOS 6/8)",
  short: "Aruba WLC",
  kind: "wireless controller",
  aliases: ["wlc", "arubaos", "aruba-controller", "aruba-mc"],
  tools: { macLookup: false, portSecurity: false, arp: false, configBackup: true },
  status: "beta",
  backup: {
    defaultCommands: [
      "show clock",
      "show running-config",
      "show version",
      "show inventory",
      "show license",
      "show switches",
      "show ip interface brief",
      "show vlan",
      "show ap database long",
      "show ap active",
      "show user-table",
      "show log system 50",
    ],
    // "no paging" lasts only for this session.
    before: ["no paging"],
    after: [],
    exit: ["exit", "exit"],
    oneAtATime: true,
    allowed: /^show\s+\S/i,
    allowedText: "show",
    configCommand: CISCO_CONFIG,
    refused: /^\s*% ?(Parse error|Invalid input)|Permission denied/im,
    refusedHelp:
      "Use an account that lands in enable mode (# prompt), for example with 'enable bypass' turned on for management users.",
    noise: [/^Building Configuration/i, /uptime is /i],
  },
};

/**
 * Any other device reached over SSH. PortBee knows nothing about it, so it turns no paging off
 * (it answers --More-- prompts instead), sends one command at a time, and still allows only
 * commands that read. Config Backups only.
 */
const other: VendorProfile = {
  id: "other",
  name: "Other (any SSH device)",
  short: "Other",
  kind: "device",
  aliases: ["generic", "ssh", "other-vendor"],
  tools: { macLookup: false, portSecurity: false, arp: false, configBackup: true },
  status: "beta",
  backup: {
    defaultCommands: ["show running-config", "show version"],
    before: [],
    after: [],
    exit: ["exit"],
    oneAtATime: true,
    // Reading verbs across common CLIs: show (most), display (Huawei, H3C), get (FortiOS),
    // more/cat/dir/ls (files), print and export (MikroTik, e.g. "/export" or "/ip address print").
    allowed:
      /^(sh|sho|show|display|dis|get|more|cat|dir|ls|print|export|\/export|\/\S+(\s+\S+)*\s+(print|export))(\s|$)/i,
    allowedText: "show, display, get, more, cat, dir, ls, print or export",
    configCommand:
      /^(sh|sho|show)\s+(run\S*|start\S*|conf\S*|current-config\S*)|^(display|dis)\s+(current|saved)-configuration|^\/?export\b|^show(\s+full-configuration)?$/i,
    refused:
      /^\s*%?\s*(Invalid input|Permission denied|Authorization failed|Command authorization failed|Insufficient privilege)/im,
    refusedHelp: "Use an account that can read the whole configuration on this device.",
    noise: [/uptime is /i],
  },
};

export const VENDORS: VendorProfile[] = [cisco, fortigate, arubaWlc, other];
/** Every vendor id, for checks that need a fixed list (server function inputs). */
export const VENDOR_IDS = VENDORS.map((vendor) => vendor.id) as [VendorId, ...VendorId[]];
export const DEFAULT_VENDOR: VendorId = "cisco";

const byId = new Map(VENDORS.map((vendor) => [vendor.id, vendor]));

export function vendorProfile(id: VendorId | null | undefined): VendorProfile {
  return byId.get(id ?? DEFAULT_VENDOR) ?? cisco;
}

/** The vendor named by a word in the device list ("fortigate", "fgt", "wlc"…), or null. */
export function vendorFromWord(word: string): VendorId | null {
  const w = word.trim().toLowerCase();
  for (const vendor of VENDORS) {
    if (vendor.id === w || vendor.aliases.includes(w)) return vendor.id;
  }
  return null;
}

export function supports(id: VendorId, tool: Tool): boolean {
  return vendorProfile(id).tools[tool];
}

/** Any vendor's config command, for code that only has the command text (diffs, the browser). */
export function isConfigCommand(command: string): boolean {
  return VENDORS.some((vendor) => vendor.backup.configCommand.test(command));
}
