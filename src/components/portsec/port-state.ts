import type { StatusKind } from "@/components/ui/status";
import type { PortSecurityPort } from "@/lib/portsec/types";

/** How a port's state shows: its words, colour and a short explanation. */
export function portState(
  status: string | null,
  errDisabled: boolean,
): { label: string; kind: StatusKind; help: string } {
  if (errDisabled || status === "err-disabled")
    return {
      label: "Err-disabled",
      kind: "down",
      help: "Shut down by the switch after a violation or error (see the reason on the right).",
    };
  switch (status?.toLowerCase()) {
    case "connected":
    case "secure":
      return { label: "Up", kind: "up", help: "Link is up." };
    case "notconnect":
      return {
        label: "Down",
        kind: "idle",
        help: "No link: nothing plugged in, or the device at the other end is off.",
      };
    case "disabled":
      return {
        label: "Admin down",
        kind: "off",
        help: "Shut down on the switch (shutdown). It stays down until someone runs no shutdown.",
      };
    case "inactive":
      return {
        label: "Inactive",
        kind: "idle",
        help: "Its VLAN doesn't exist on the switch, or isn't active.",
      };
    case "sfpabsent":
    case "xcvrabsent":
      return { label: "No SFP", kind: "off", help: "No transceiver in the port." };
    case "faulty":
      return {
        label: "Faulty",
        kind: "down",
        help: "The switch reports a hardware fault on this port.",
      };
    case "suspended":
      return {
        label: "Suspended",
        kind: "idle",
        help: "Suspended (usually an EtherChannel member that doesn't match).",
      };
    case "monitoring":
      return { label: "Monitoring", kind: "up", help: "A SPAN destination port." };
    case "configured":
      return { label: "—", kind: "off", help: "The switch didn't report a state for this port." };
    default:
      return { label: status ?? "—", kind: "idle", help: status ?? "" };
  }
}

/** A port's or interface's state, with words that fit what it is (a VLAN interface has no cable). */
export function interfaceState(port: PortSecurityPort): {
  label: string;
  kind: StatusKind;
  help: string;
} {
  const state = portState(port.status, port.errDisabled);
  if (port.kind === "vlan" || port.kind === "logical") {
    if (port.status === "connected") return { ...state, help: "Up, and its line protocol is up." };
    if (port.status === "notconnect")
      return {
        ...state,
        help:
          port.kind === "vlan"
            ? "Line protocol down: no port in this VLAN is up and forwarding, or the VLAN doesn't exist on the switch."
            : "Line protocol down.",
      };
    if (port.status === "disabled")
      return { ...state, help: "Shut down on the switch (shutdown)." };
  }
  if (port.kind === "port-channel" && port.status === "notconnect")
    return { ...state, help: "No member port is bundled and up." };
  return state;
}

/** "10,20,30-40" as people read it: "all" for every VLAN. */
export function vlanList(list: string | null): string {
  if (!list) return "—";
  if (list === "1-4094" || list === "1-4095") return "All";
  if (list === "none") return "None";
  return list.replace(/,/g, ", ");
}

export type StateFilter = "up" | "down" | "admin" | "err" | "other" | "violations";

export const STATE_FILTERS: { id: StateFilter; label: string; kind: StatusKind; help: string }[] = [
  { id: "up", label: "Up", kind: "up", help: "Link is up." },
  { id: "down", label: "Down", kind: "idle", help: "No link (notconnect)." },
  { id: "admin", label: "Admin down", kind: "off", help: "Shut down on the switch (shutdown)." },
  {
    id: "err",
    label: "Err-disabled",
    kind: "down",
    help: "Shut down by the switch after a violation or error.",
  },
  {
    id: "other",
    label: "Other",
    kind: "off",
    help: "Inactive, no SFP, faulty, suspended, or no state reported.",
  },
  {
    id: "violations",
    label: "Violations",
    kind: "down",
    help: "Port security counted at least one violation.",
  },
];

/** Whether a port is in a state filter. Filters picked together show ports in any of them. */
export function matchesState(port: PortSecurityPort, filter: StateFilter): boolean {
  const err = port.errDisabled || port.status === "err-disabled";
  switch (filter) {
    case "err":
      return err;
    case "violations":
      return port.violationCount > 0;
    case "up":
      return (
        !err &&
        (port.status === "connected" || port.status === "secure" || port.status === "monitoring")
      );
    case "down":
      return !err && port.status === "notconnect";
    case "admin":
      return !err && port.status === "disabled";
    case "other":
      return (
        !err &&
        !["connected", "secure", "monitoring", "notconnect", "disabled"].includes(port.status ?? "")
      );
  }
}

const SHORT: [RegExp, string][] = [
  [/^TwentyFiveGigE/i, "Twe"],
  [/^TenGigabitEthernet/i, "Te"],
  [/^TwoGigabitEthernet/i, "Tw"],
  [/^FortyGigabitEthernet/i, "Fo"],
  [/^HundredGigE/i, "Hu"],
  [/^GigabitEthernet/i, "Gi"],
  [/^FastEthernet/i, "Fa"],
  [/^Port-channel/i, "Po"],
];

/** "TenGigabitEthernet1/1/1" → "Te1/1/1", as the switch prints it in its own tables. */
export function shortName(name: string): string {
  for (const [pattern, short] of SHORT) if (pattern.test(name)) return name.replace(pattern, short);
  return name;
}

export function modeLabel(port: PortSecurityPort): string {
  return port.mode === "trunk"
    ? "Trunk"
    : port.mode === "access"
      ? "Access"
      : port.mode === "routed"
        ? "Routed"
        : "—";
}
