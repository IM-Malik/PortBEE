import { execFile, spawn, type ChildProcess } from "node:child_process";
import dns from "node:dns/promises";
import { promisify } from "node:util";
import { parsePingOutput, parseTraceLine, type PingSample, type TraceHop } from "./parse.ts";

const execFileAsync = promisify(execFile);

// A hostname or an IP address. The leading-dash rule keeps it from ever being read as an option.
const HOST = /^(?!-)[A-Za-z0-9._:-]{1,253}$/;

export function validHost(host: string): boolean {
  return HOST.test(host);
}

/** Advanced settings for ping: the payload size in bytes, and the don't fragment bit. */
export type PingOptions = { size?: number | null; dontFragment?: boolean };

/** The ping command's arguments on this system. */
export function pingArgs(
  host: string,
  options: PingOptions = {},
  platform: NodeJS.Platform = process.platform,
): string[] {
  const win = platform === "win32";
  const mac = platform === "darwin";
  const extra: string[] = [];
  if (options.size !== null && options.size !== undefined)
    extra.push(win ? "-l" : "-s", String(options.size));
  if (options.dontFragment) extra.push(...(win ? ["-f"] : mac ? ["-D"] : ["-M", "do"]));
  // The wait is in milliseconds on Windows and macOS, in seconds on Linux.
  return win
    ? ["-n", "1", "-w", "2000", ...extra, host]
    : mac
      ? ["-c", "1", "-W", "2000", ...extra, host]
      : ["-c", "1", "-W", "2", ...extra, host];
}

/** Send one ping. Meant to be called by the browser once per interval. */
export async function pingOnce(host: string, options: PingOptions = {}): Promise<PingSample> {
  if (!validHost(host)) throw new Error("Enter a hostname or an IP address.");
  const args = pingArgs(host, options);
  try {
    const { stdout } = await execFileAsync("ping", args, {
      timeout: 6000,
      windowsHide: true,
      encoding: "utf8",
    });
    return parsePingOutput(String(stdout));
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string; code?: string | number };
    if (failed.code === "ENOENT")
      throw new Error("The ping command is not available on the server.", { cause: error });
    const text = `${failed.stdout ?? ""}\n${failed.stderr ?? ""}`;
    if (
      /unknown host|could not find host|name or service not known|temporary failure in name resolution|cannot resolve/i.test(
        text,
      )
    ) {
      throw new Error("That hostname could not be found.", { cause: error });
    }
    // ping exits non-zero when nothing came back. Its output says why.
    const parsed = parsePingOutput(text);
    return { ...parsed, ok: false, ms: null, ttl: null, note: parsed.note ?? "No reply" };
  }
}

type Job = {
  host: string;
  hops: Map<number, TraceHop>;
  names: Map<string, string | null>;
  done: boolean;
  error: string | null;
  child: ChildProcess | null;
  buffer: string;
  stderr: string;
  finishedAt: number | null;
};

const jobs = new Map<string, Job>();
const MAX_RUNNING = 8;
const KEEP_FINISHED_MS = 10 * 60 * 1000;
const TRACE_TIMEOUT_MS = 120_000;

function sweep() {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (job.done && job.finishedAt !== null && now - job.finishedAt > KEEP_FINISHED_MS)
      jobs.delete(id);
  }
}

function finish(job: Job) {
  job.done = true;
  job.finishedAt ??= Date.now();
}

function lastLine(text: string): string {
  return text.trim().split(/\r?\n/).filter(Boolean).pop() ?? "";
}

function resolveName(job: Job, address: string) {
  if (job.names.has(address)) return;
  job.names.set(address, null);
  const lookup = dns.reverse(address).then((names) => names[0] ?? null);
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500));
  void Promise.race([lookup, timeout])
    .then((name) => {
      job.names.set(address, name);
      for (const hop of job.hops.values()) if (hop.address === address) hop.name = name;
    })
    .catch(() => job.names.set(address, null));
}

function ingest(job: Job, line: string) {
  const hop = parseTraceLine(line);
  if (!hop) return;
  if (hop.address) {
    hop.name = job.names.get(hop.address) ?? null;
    resolveName(job, hop.address);
  }
  job.hops.set(hop.hop, hop);
}

/** Start a traceroute in the background and return an id to poll. */
export function startTrace(host: string, options: TraceOptions = {}): string {
  if (!validHost(host)) throw new Error("Enter a hostname or an IP address.");
  sweep();
  if ([...jobs.values()].filter((job) => !job.done).length >= MAX_RUNNING) {
    throw new Error("Too many traces are running. Try again in a moment.");
  }

  const id = crypto.randomUUID();
  const job: Job = {
    host,
    hops: new Map(),
    names: new Map(),
    done: false,
    error: null,
    child: null,
    buffer: "",
    stderr: "",
    finishedAt: null,
  };
  jobs.set(id, job);

  const win = process.platform === "win32";
  const command = win ? "tracert" : "traceroute";
  const args = traceArgs(host, options);

  let child: ChildProcess;
  try {
    child = spawn(command, args, { windowsHide: true });
  } catch (error) {
    job.error = error instanceof Error ? error.message : "Could not start the trace.";
    finish(job);
    return id;
  }
  job.child = child;

  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    job.buffer += chunk;
    // A line never ends this long; a runaway one is dropped (E-12).
    if (job.buffer.length > 65_536) job.buffer = "";
    const lines = job.buffer.split(/\r?\n/);
    job.buffer = lines.pop() ?? "";
    for (const line of lines) ingest(job, line);
  });
  child.stderr?.on("data", (chunk: Buffer | string) => {
    // Only the end is read (the last line, or a permission message): kept small (E-12).
    job.stderr = (job.stderr + String(chunk)).slice(-16_384);
  });
  child.on("error", (error: NodeJS.ErrnoException) => {
    job.error =
      error.code === "ENOENT"
        ? `${command} is not installed on the server.${win ? "" : " Install it, for example: sudo apt install traceroute"}`
        : error.message;
    finish(job);
  });
  const timer = setTimeout(() => {
    if (job.done) return;
    job.error ??= "The trace took too long and was stopped.";
    child.kill();
    finish(job);
  }, TRACE_TIMEOUT_MS);
  child.on("close", (code) => {
    clearTimeout(timer);
    if (job.buffer) ingest(job, job.buffer);
    job.buffer = "";
    if (job.hops.size === 0 && !job.error) {
      job.error =
        /operation not permitted|not enough privileges|requires? root|permission denied/i.test(
          job.stderr,
        ) &&
        options.protocol &&
        options.protocol !== "udp"
          ? `An ${options.protocol.toUpperCase()} trace needs permission for raw network packets, which the PortBee service doesn't have. Use UDP, or reinstall with: sudo ./scripts/install/install.sh --raw-trace`
          : lastLine(job.stderr) || (code ? "The trace failed." : "No hops were reported.");
    }
    finish(job);
  });
  return id;
}

export function pollTrace(id: string): { hops: TraceHop[]; done: boolean; error: string | null } {
  sweep(); // finished traces nobody came back for are let go here too, not only when one starts (E-13)
  const job = jobs.get(id);
  if (!job) throw new Error("That trace is no longer available. Start it again.");
  return {
    hops: [...job.hops.values()].sort((a, b) => a.hop - b.hop).map((hop) => ({ ...hop })),
    done: job.done,
    error: job.error,
  };
}

export function stopTrace(id: string): void {
  const job = jobs.get(id);
  if (!job || job.done) return;
  job.child?.kill();
  finish(job);
}

/** Advanced settings for traceroute: how many hops at most, and what it sends. */
export type TraceOptions = { maxHops?: number; protocol?: "udp" | "icmp" | "tcp"; port?: number };

/** The traceroute (tracert on Windows) arguments on this system. */
export function traceArgs(
  host: string,
  options: TraceOptions = {},
  platform: NodeJS.Platform = process.platform,
): string[] {
  const hops = String(Math.min(64, Math.max(1, options.maxHops ?? 30)));
  // tracert on Windows only sends ICMP.
  if (platform === "win32") return ["-d", "-h", hops, "-w", "1000", host];
  const how: string[] = [];
  if (options.protocol === "icmp") how.push("-I");
  if (options.protocol === "tcp")
    how.push(
      ...(platform === "darwin" ? ["-P", "tcp"] : ["-T"]),
      "-p",
      String(options.port ?? 443),
    );
  return ["-n", "-m", hops, "-w", "1", "-q", "2", ...how, host];
}
