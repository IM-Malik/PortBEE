export type AddressFamily = "A" | "AAAA";

export type HostAddress = {
  ip: string;
  family: AddressFamily;
};

export type PortResult = {
  port: number;
  open: boolean;
  ms: number | null;
};

export type IpProbe = {
  ip: string;
  family: AddressFamily | "host";
  ports: PortResult[];
};

export type HostStatus = "up" | "down" | "unresolved";

export type HostProbeResult = {
  input: string;
  hostname: string;
  ports: number[];
  addresses: HostAddress[];
  cnames: string[];
  probes: IpProbe[];
  status: HostStatus;
  latencyMs: number | null;
  error: string | null;
  checkedAt: string;
};

export type ProbeJobStatus = "idle" | "queued" | "scanning" | "done" | "error" | "cancelled";

export type ProbeRow = {
  id: string;
  input: string;
  job: ProbeJobStatus;
  result: HostProbeResult | null;
};

export const DEFAULT_PORTS = [443, 80] as const;
export const MAX_HOSTS_PER_SCAN = 500;
