import {
  Activity,
  Cable,
  Calculator,
  DatabaseBackup,
  FileBadge,
  Gauge,
  Hash,
  MousePointerClick,
  Network,
  Radar,
  Server,
  Shield,
  Star,
  type LucideIcon,
} from "lucide-react";

import type { ToolTab } from "@/lib/nav/search";

export type { ToolTab };

export type Tool = {
  id: ToolTab;
  label: string;
  title: string;
  description: string;
  icon: LucideIcon;
  group: string;
  /** Wide tables: the page uses more of the screen, with smaller side margins. */
  wide?: boolean;
};

export const TOOLS: Tool[] = [
  {
    id: "devices",
    label: "Devices",
    title: "Devices",
    description:
      "Your switches, firewalls and controllers, organised in groups. Every tool picks devices from this list.",
    icon: Server,
    group: "Inventory",
  },
  {
    id: "ipam",
    label: "IPAM",
    title: "IPAM",
    description:
      "Keep networks, VLANs, and which addresses are in use. A scan updates what is up, down, and free.",
    icon: Network,
    group: "Inventory",
  },
  {
    id: "renewals",
    label: "Certs & Licenses",
    title: "Certificates & Licenses",
    description:
      "Keep track of certificates, hardware licenses and support contracts, who to renew them with, and what ends soon.",
    icon: FileBadge,
    group: "Inventory",
  },
  {
    id: "hosts",
    label: "Host Check",
    title: "Host Check",
    description: "Check if hostnames resolve and respond, then export the table.",
    icon: Activity,
    group: "Troubleshoot",
  },
  {
    id: "subnet",
    label: "Subnet Scan",
    title: "Subnet Scan",
    description:
      "Scan a subnet once to see which addresses answer. Nothing is saved; to track addresses over time, use IPAM.",
    icon: Radar,
    group: "Troubleshoot",
  },
  {
    id: "ping",
    label: "Ping & Trace",
    title: "Ping & Trace",
    description: "Watch latency to a host live, or trace the route to it hop by hop.",
    icon: Gauge,
    group: "Troubleshoot",
  },
  {
    id: "find",
    label: "MAC Lookup",
    title: "MAC Lookup",
    description: "Look up MAC addresses on your switches and show the access port each one is on.",
    icon: Cable,
    group: "Switches",
  },
  {
    id: "portsec",
    label: "Port Inspector",
    title: "Port Inspector",
    wide: true,
    description:
      "See every port's state and port-security settings (max MACs, sticky addresses and violations) on the switches you choose.",
    icon: Shield,
    group: "Switches",
  },
  {
    id: "favorites",
    label: "Favourite Ports",
    title: "Favourite Ports",
    description: "Bookmark switch ports with your own label and note, so you can find them again.",
    icon: Star,
    group: "Switches",
  },
  {
    id: "buttons",
    label: "Buttons",
    title: "Buttons",
    description:
      "Save a set of commands for chosen devices as a button. One click shows what will run, then runs it after you confirm.",
    icon: MousePointerClick,
    group: "Automate",
  },
  {
    id: "backups",
    label: "Config Backups",
    title: "Config Backups",
    description:
      "Save the config of your switches, firewalls and wireless controllers by hand or on a schedule, and see exactly what changed.",
    icon: DatabaseBackup,
    group: "Automate",
  },
  {
    id: "mac",
    label: "MAC Formatter",
    title: "MAC Formatter",
    description: "Rewrite MAC addresses as colon, dash, or Cisco format.",
    icon: Hash,
    group: "Utilities",
  },
  {
    id: "calc",
    label: "Subnet Calculator",
    title: "Subnet Calculator",
    description:
      "Work out a network's range, mask and host count, or split it into smaller subnets.",
    icon: Calculator,
    group: "Utilities",
  },
];

export const TOOL_GROUPS = ["Inventory", "Troubleshoot", "Switches", "Automate", "Utilities"];
