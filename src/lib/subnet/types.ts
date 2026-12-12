export type SubnetHostStatus = "up" | "down";

export type SubnetHostResult = {
  ip: string;
  status: SubnetHostStatus;
  hostname: string | null;
  mac: string | null;
  latencyMs: number | null;
  ttl: number | null;
  openPorts: number[];
  error: string | null;
  /** What found it, with Advanced settings: "ICMP", "TCP 443", "UDP 53" or "ARP". */
  foundBy?: string | null;
};

export type SubnetRow = {
  ip: string;
  job: "queued" | "scanning" | "done" | "error";
  result: SubnetHostResult | null;
};
