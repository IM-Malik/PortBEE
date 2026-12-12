export type PortMac = {
  mac: string;
  vlan: string;
  type: "sticky" | "dynamic" | "static" | "other";
};

export type PortSecurityPort = {
  interface: string;
  member: number | null;
  status: string | null;
  /** Port security is set up on this port. Ports without it are listed too, with their state only. */
  secured: boolean;
  /** The port's description ("Name" in show interfaces status). */
  description: string;
  /** Its VLAN as the switch shows it: a number, trunk, routed… */
  vlan: string;
  maxMacs: number;
  currentMacs: number;
  stickyMacs: number;
  violationMode: string;
  violationCount: number;
  errDisabled: boolean;
  errReason: string | null;
  macs: PortMac[];
  /** A front-panel port, a port-channel, a VLAN interface (SVI), or another logical one (loopback, tunnel). */
  kind: "physical" | "port-channel" | "vlan" | "logical";
  /** How it carries VLANs, when known. */
  mode: "access" | "trunk" | "routed" | null;
  /** Trunks: the native VLAN. */
  nativeVlan: string | null;
  /** Trunks: the VLANs allowed on it ("10,20,30-40", "1-4094", "none"). */
  allowedVlans: string | null;
  /** Trunks: the VLANs really passing (allowed, active and forwarding), from show interfaces trunk. */
  forwardingVlans: string | null;
  /** Port-channels: their member ports and each one's state in the bundle. */
  channelMembers: ChannelMember[];
  /** Port-channels: LACP, PAgP or static ("On"). */
  channelProtocol: string | null;
  /** Member ports: the port-channel they are in ("Port-channel1"). */
  channelGroup: string | null;
  /** Layer 3: its addresses, like "10.0.10.1/24" (secondaries marked). */
  addresses: string[];
  /** Layer 3: gateway addresses shared with another switch (HSRP, VRRP), like "10.0.10.254 (HSRP 10)". */
  virtualIps: string[];
  /** Line protocol, for logical interfaces: up or down. */
  lineProtocol: "up" | "down" | null;
};

export type ChannelMember = {
  interface: string;
  /** Bundled, Down, Suspended, Stand-alone, Hot-standby, Waiting… */
  state: string;
  /** In the bundle and passing traffic. */
  bundled: boolean;
};

export type PortSecuritySwitch = {
  switchIp: string;
  switchName: string;
  ok: boolean;
  error: string | null;
  ports: PortSecurityPort[];
  members: number[];
  raw: string | null;
};
