export type MacHit = {
  mac: string;
  switchIp: string;
  switchName: string;
  port: string;
  vlan: string;
  kind: "access" | "uplink";
  /**
   * table  = seen in the switch's address table right now
   * config = written into the port's port-security config, but not in the table (device off or moved)
   * both   = in the table and in that port's config
   */
  source?: "table" | "config" | "both";
  /** For config and both: a learned (sticky) address or one typed in by hand (static). */
  configType?: "sticky" | "static";
};

export type SwitchSearch = {
  switchIp: string;
  switchName: string;
  ok: boolean;
  error: string | null;
  /** Set when the port configuration could not be read, so config matches may be missing. */
  configNote?: string | null;
  hits: MacHit[];
};

/** Switches MAC Lookup asks at the same time: fixed on Community; Advanced settings choose one of SWITCH_CHOICES. */
export const SWITCHES_AT_ONCE = 5;
export const SWITCH_CHOICES = [1, 5, 10, 20] as const;
