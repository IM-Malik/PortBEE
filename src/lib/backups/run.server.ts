import { createHash } from "node:crypto";
import type { Client } from "ssh2";
import { connectSwitch } from "../ssh/options.ts";
import {
  copyIds,
  deleteCopy,
  newRunFolder,
  readCopyMeta,
  writeCopy,
  writeStatus,
} from "./copies.server.ts";
import { parseSwitchLine } from "../switches/parse.ts";
import { sectionsOf } from "./sections.ts";
import {
  VENDORS as VENDORS_LIST,
  isConfigCommand,
  vendorProfile,
  type VendorId,
  type VendorProfile,
} from "../vendors/catalog.ts";
import type { CommandSet, RunLogLine, RunResult } from "./types.ts";
import { NO_LOGIN } from "../devices/logins.server.ts";

export { sectionsOf };

type Login = { username: string; password: string };

/** Receives a run's steps as they happen, for the live progress on the page. */
export type RunReporter = {
  log(level: RunLogLine["level"], text: string, device?: string | null): void;
  /** `done` devices finished out of `total`, with a fraction for the one in progress. */
  progress(done: number, total: number, current: string | null): void;
};

// How far into one device each step is, for the progress bar.
const STEP = { connect: 0.05, signedIn: 0.15, commands: 0.75, saved: 0.9 };

/**
 * Backs up the devices, `atOnce` at a time (audit E-5: one after another, 500 devices with a few
 * unreachable took hours), into one folder for the run named with the time it started. One
 * failing device never stops the others. Each log line names its device.
 */
export async function runBackups(
  lines: string[],
  /** One login for every device, or each device's own (its device login, from the Devices page). */
  login: Login | ((ip: string, vendor: VendorId) => Login | null),
  /** The commands per vendor, or one list for every device. */
  commands: CommandSet | string[],
  keep: number,
  how: "manual" | "scheduled",
  by: string | null,
  signal?: AbortSignal,
  /** Told about every step, for the live progress on the page. */
  report?: RunReporter,
  /** Devices backed up at the same time (Backup settings; 1 to 10). */
  atOnce = 1,
): Promise<RunResult[]> {
  const results: RunResult[] = [];
  const targets = lines
    .map(parseSwitchLine)
    .filter((target) => target !== null && vendorProfile(target.vendor).tools.configBackup)
    .map((target) => target!);
  const total = targets.length;
  const pool = Math.max(1, Math.min(10, Math.round(atOnce)));
  report?.log(
    "info",
    `Backing up ${total === 1 ? "1 device" : `${total} devices`}${total > 1 ? (pool === 1 ? ", one after another" : `, ${Math.min(pool, total)} at a time`) : ""}.`,
  );
  // The run's folder is made when the first copy is saved, so a run where every device fails leaves none.
  const startedAt = new Date();
  let folder: Promise<string> | null = null;
  const runFolder = () => (folder ??= newRunFolder(startedAt));
  // How far each device is (0 to 1), for one progress bar over all of them.
  const parts = new Array<number>(total).fill(0);
  let skipped = 0;
  const backUp = async (index: number, target: (typeof targets)[number]) => {
    const name = target.name || target.ip;
    if (signal?.aborted) {
      skipped += 1;
      return;
    }
    const profile = vendorProfile(target.vendor);
    const list = Array.isArray(commands)
      ? commands
      : (commands[target.vendor] ?? profile.backup.defaultCommands);
    const at = new Date().toISOString();
    const step = (part: number) => {
      parts[index] = part;
      report?.progress(
        parts.reduce((sum, value) => sum + value, 0),
        total,
        name,
      );
    };
    const log = (level: RunLogLine["level"], text: string) => report?.log(level, text, name);
    try {
      const account = typeof login === "function" ? login(target.ip, target.vendor) : login;
      if (!account) throw new Error(NO_LOGIN);
      step(STEP.connect);
      log("info", `Connecting to ${target.ip} (${profile.short}) as ${account.username}…`);
      const raw = await collect(target.ip, account, profile, list, signal, (event) => {
        if (event.kind === "signed-in") {
          step(STEP.signedIn);
          log(
            "info",
            `Signed in. Running ${list.length === 1 ? "1 command" : `${list.length} commands`}.`,
          );
        } else {
          step(STEP.signedIn + (STEP.commands - STEP.signedIn) * (event.index / list.length));
          log("info", `${event.index + 1}/${list.length}  ${event.command}`);
        }
      });
      step(STEP.commands);
      log("info", `Received ${formatBytes(Buffer.byteLength(raw))}. Saving…`);
      const body = buildBody(raw, list, profile);
      const saved = await store(
        await runFolder(),
        target.ip,
        name,
        body,
        { at, by, how, commands: list, vendor: target.vendor },
        keep,
      );
      await writeStatus(target.ip, { at, ok: true, error: null, name, ip: target.ip });
      step(STEP.saved);
      log(
        "ok",
        `Saved in ${saved.id}. ${saved.changed ? "The config changed since the previous version." : "No config change since the previous version."}`,
      );
      results.push({
        ip: target.ip,
        name,
        vendor: target.vendor,
        ok: true,
        error: null,
        changed: saved.changed,
      });
    } catch (err) {
      const error = signal?.aborted ? "Cancelled." : friendly(err, profile);
      await writeStatus(target.ip, { at, ok: false, error, name, ip: target.ip });
      log(
        signal?.aborted ? "warn" : "error",
        signal?.aborted ? "Cancelled while backing up." : `Failed: ${error}`,
      );
      results.push({
        ip: target.ip,
        name,
        vendor: target.vendor,
        ok: false,
        error,
        changed: false,
      });
    }
    step(1);
  };
  let next = 0;
  const worker = async () => {
    while (next < total) {
      const index = next++;
      await backUp(index, targets[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(pool, total) }, worker));
  if (skipped) report?.log("warn", `Cancelled. ${skipped} of ${total} devices were not backed up.`);
  // Results in the device list's order, whatever order they finished in.
  const order = new Map(targets.map((target, index) => [target.ip, index]));
  results.sort((a, b) => (order.get(a.ip) ?? 0) - (order.get(b.ip) ?? 0));
  report?.progress(signal?.aborted ? results.length : total, total, null);
  return results;
}

function formatBytes(bytes: number): string {
  return bytes < 1024 ? `${bytes} bytes` : `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
}

function friendly(err: unknown, profile: VendorProfile): string {
  const message = err instanceof Error ? err.message : String(err);
  const what = `The ${profile.kind}`;
  if (/authentication|All configured authentication methods failed/i.test(message))
    return `${what} refused the login.`;
  if (/ECONNREFUSED/.test(message)) return "Nothing answered on SSH (port 22).";
  if (/EHOSTUNREACH|ENETUNREACH|Timed out|ETIMEDOUT/i.test(message))
    return `${what} did not answer in time.`;
  return message;
}

type CollectEvent = { kind: "signed-in" } | { kind: "command"; index: number; command: string };

/** Opens a shell, sends the commands, and returns everything the device printed. */
async function collect(
  ip: string,
  login: Login,
  profile: VendorProfile,
  commands: string[],
  signal?: AbortSignal,
  onEvent?: (event: CollectEvent) => void,
): Promise<string> {
  const conn = await connectSwitch(ip, login.username, login.password, 10000);
  onEvent?.({ kind: "signed-in" });
  const onAbort = () => conn.end();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await shell(conn, profile, commands, (index) =>
      onEvent?.({ kind: "command", index, command: commands[index] }),
    );
  } finally {
    signal?.removeEventListener("abort", onAbort);
    conn.end();
  }
}

const MAX_BACKUP_CHARS = 64 * 1024 * 1024;

// A pager prompt at the end of what arrived so far: "--More--", "--More-- (q) quit …".
const PAGER = /--\s?More\s?--[^\n]*$/i;

/**
 * Runs the commands in one shell session. `onCommand` is told when the device echoes each of
 * `commands` back, which is when it starts on it (commands sent in one go are worked through in order).
 */
function shell(
  conn: Client,
  profile: VendorProfile,
  commands: string[],
  onCommand?: (index: number) => void,
): Promise<string> {
  const { before, after, exit, oneAtATime } = profile.backup;
  const queue = [...before, ...commands, ...after, ...exit];
  return new Promise((resolve, reject) => {
    let out = "";
    // Progress: the next command to look for, and where in the output to look from.
    let seen = 0;
    let seenAt = 0;
    const echo = (command: string) => new RegExp(`[#>$]\\s*${escape(command)}\\s*[\\r\\n]`, "i");
    let finished = false;
    let idle: ReturnType<typeof setTimeout> | null = null;
    let settle: ReturnType<typeof setTimeout> | null = null;
    // Every way out (done, timed out, shell error) goes through finish: the timers are cleared and
    // nothing runs after it (audit C-8).
    const finish = (error: Error | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (idle) clearTimeout(idle);
      if (settle) clearTimeout(settle);
      if (error) reject(error);
      else resolve(out);
    };
    const done = () => finish(null);
    const timer = setTimeout(
      () => {
        conn.end();
        finish(new Error("Timed out."));
      },
      60000 + commands.length * 30000,
    );
    conn.shell((err, stream) => {
      if (err) {
        finish(err);
        return;
      }
      // One at a time: the next command goes out once the output has paused at a prompt.
      const sendNext = () => {
        const next = queue.shift();
        if (next !== undefined) stream.write(`${next}\n`);
      };
      stream.on("data", (chunk: Buffer) => {
        out += chunk.toString();
        // A config is never this big: a device that won't stop sending fails the backup instead of
        // filling the server's memory (E-12). Not cut short, which would save a broken config.
        if (out.length > MAX_BACKUP_CHARS) {
          conn.end();
          finish(new Error("The device sent far more output than any configuration. Stopped."));
          return;
        }
        for (
          let match = seen < commands.length ? echo(commands[seen]).exec(out.slice(seenAt)) : null;
          match;
        ) {
          seenAt += match.index + match[0].length;
          onCommand?.(seen);
          seen++;
          match = seen < commands.length ? echo(commands[seen]).exec(out.slice(seenAt)) : null;
        }
        // Answer a pager prompt (FortiOS always pages; others only if paging could not be turned off).
        if (PAGER.test(out.slice(-200))) {
          if (settle) clearTimeout(settle);
          stream.write(" ");
          return;
        }
        if (oneAtATime) {
          if (settle) clearTimeout(settle);
          settle = setTimeout(() => {
            if (/[#>$]\s?$/.test(out.slice(-50))) sendNext();
          }, 250);
        }
        // Some devices keep the session open after "exit" (a second mode to leave, a goodbye
        // banner). Once the exit was echoed and nothing more arrives for a moment, close it.
        if (/[#>$]\s*(exit|logout)\s*$/im.test(out.slice(-400))) {
          if (idle) clearTimeout(idle);
          idle = setTimeout(() => {
            stream.end();
            done();
          }, 3000);
        }
      });
      stream.on("close", done);
      if (!oneAtATime) {
        for (const command of queue.splice(0)) stream.write(`${command}\n`);
      }
    });
  });
}

const PROMPT = /^[\w.()/:[\] -]+[#>]\s*$/;

function escape(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * What a terminal would show: carriage returns and backspaces overwrite (that is how pagers
 * erase "--More--"), colour codes are dropped, and so are pager prompts that were not erased.
 */
export function screenLines(raw: string): string[] {
  // eslint-disable-next-line no-control-regex -- terminal colour codes start with ESC.
  const clean = raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  return clean.split("\n").map((line) => {
    const cells: string[] = [];
    let cursor = 0;
    for (const ch of line) {
      if (ch === "\r") cursor = 0;
      else if (ch === "\b") cursor = Math.max(0, cursor - 1);
      else {
        cells[cursor] = ch;
        cursor++;
      }
    }
    return Array.from(cells, (ch) => ch ?? " ")
      .join("")
      .replace(/ ?--\s?More\s?--[^\n]*?(\s{2,}|$)/gi, "")
      .trimEnd();
  });
}

/** Splits the raw session into each command's output. */
export function splitOutput(raw: string, commands: string[]): Map<string, string> {
  const lines = screenLines(raw);
  const echo = (command: string) => new RegExp(`[#>]\\s*${escape(command)}\\s*$`, "i");
  const starts = commands.map((command) => lines.findIndex((line) => echo(command).test(line)));
  // The switch's own prompt ("core-1#"), learned from the first echoed command. Any line that
  // starts with it ends the output before it, whatever was typed after it.
  const firstEcho = starts.find((n) => n >= 0);
  const promptText =
    firstEcho !== undefined ? lines[firstEcho].match(/^(.*?[#>])/)?.[1]?.trim() : undefined;
  const isPrompt = (line: string) =>
    PROMPT.test(line) || (promptText ? line.trimStart().startsWith(promptText) : false);
  const sections = new Map<string, string>();
  commands.forEach((command, i) => {
    const start = starts[i];
    if (start < 0) {
      sections.set(command, "");
      return;
    }
    const later = starts.slice(i + 1).filter((n) => n > start);
    let end = later.length ? Math.min(...later) : lines.length;
    // Stop at the prompt that ends this command.
    for (let n = start + 1; n < end; n++) {
      if (isPrompt(lines[n]) || /[#>]\s*exit\s*$/i.test(lines[n])) {
        end = n;
        break;
      }
    }
    let body = lines.slice(start + 1, end);
    if (isConfigCommand(command)) {
      body = body.filter((line) => !/^Building configuration/i.test(line));
    }
    while (body.length && !body[0].trim()) body.shift();
    while (body.length && !body[body.length - 1].trim()) body.pop();
    sections.set(command, body.join("\n"));
  });
  return sections;
}

/** The saved file body: each command's output under a header line. */
export function buildBody(
  raw: string,
  commands: string[],
  profile: VendorProfile = vendorProfile("cisco"),
): string {
  const sections = splitOutput(raw, commands);
  // The config is what matters most. If the device refused it, the login lacks rights: say so.
  // (Other commands may simply not exist on some models; their error is kept as is.)
  const key = commands.find((command) => profile.backup.configCommand.test(command)) ?? commands[0];
  if (profile.backup.refused.test(sections.get(key) ?? "")) {
    throw new Error(`The ${profile.kind} would not run "${key}". ${profile.backup.refusedHelp}`);
  }
  if ([...sections.values()].every((text) => !text.trim())) {
    throw new Error(`The ${profile.kind} returned nothing for the backup commands.`);
  }
  return commands
    .map((command) => `! ===== ${command} =====\n${sections.get(command) ?? ""}\n`)
    .join("\n");
}

/** Lines that change on every save without a real change, for every vendor. */
export const NOISE: RegExp[] = VENDORS_LIST.flatMap((vendor) => vendor.backup.noise);

/** A config line as it is compared: random-salted secrets and the like made stable. */
export function normalizeLine(line: string): string {
  let out = line;
  for (const vendor of VENDORS_LIST)
    if (vendor.backup.normalize) out = vendor.backup.normalize(out);
  return out;
}

/**
 * What decides "the config changed": only the config sections, without timestamps or values
 * that change every time. Clock, logs, uptime and counters are not counted.
 * With no config command in the list, every section counts.
 */
export function fingerprint(body: string): string {
  const sections = sectionsOf(body);
  const config = sections.filter((section) => isConfigCommand(section.command));
  const counted =
    (config.length ? config : sections).map((section) => section.output).join("\n") || body;
  const meaningful = counted
    .split("\n")
    .filter((line) => !NOISE.some((re) => re.test(line.trim())))
    .map(normalizeLine)
    .join("\n");
  return createHash("sha256").update(meaningful).digest("hex");
}

/**
 * Saves the device's copy in the run's folder, and keeps only its newest `keep` copies.
 * `changed` tells whether the config differs from the copy before.
 */
async function store(
  runId: string,
  ip: string,
  name: string,
  body: string,
  meta: {
    at: string;
    by: string | null;
    how: "manual" | "scheduled";
    commands: string[];
    vendor: VendorId;
  },
  keep: number,
): Promise<{ changed: boolean; id: string; file: string }> {
  const hash = fingerprint(body);
  const before = (await copyIds(ip)).filter((id) => id !== runId).at(-1);
  const previous = before ? await readCopyMeta(ip, before) : null;
  const changed = previous?.hash !== hash;
  const header = `! PortBee config backup of ${name} (${ip}), ${vendorProfile(meta.vendor).name}\n! Taken ${meta.at} (${meta.how}${meta.by ? `, by ${meta.by}` : ""})\n!\n`;
  const file = await writeCopy(
    runId,
    { ...meta, refreshedAt: null, bytes: Buffer.byteLength(body), changed, hash, name, ip },
    header + body,
  );
  // Keep only the newest copies of this device; a run folder left empty is removed.
  const ids = await copyIds(ip);
  // The limit applies where copies are browsed from: here, or storage with Remote.
  for (const old of ids.slice(0, Math.max(0, ids.length - keep)))
    await deleteCopy(ip, old, "browsing");
  return { changed, id: runId, file };
}

/**
 * Settings → "Test sign-in": does what a backup does on one device, without saving anything. It
 * signs in, then runs the vendor's config command, and says which step failed. An account that
 * signs in but lands in user mode (">" on Cisco) passes MAC Lookup but can't read the config.
 */
export async function checkLogin(
  device: { ip: string; name: string; vendor: VendorId },
  login: Login,
  commands?: string[],
): Promise<{ ok: boolean; steps: { ok: boolean; text: string }[] }> {
  const profile = vendorProfile(device.vendor);
  const who = `${device.name && device.name !== device.ip ? `${device.name} (${device.ip})` : device.ip}`;
  const steps: { ok: boolean; text: string }[] = [];
  const list = commands?.length ? commands : profile.backup.defaultCommands;
  const config = list.find((command) => profile.backup.configCommand.test(command)) ?? list[0];
  let raw: string;
  try {
    raw = await collect(device.ip, login, profile, [config], undefined, (event) => {
      if (event.kind === "signed-in")
        steps.push({ ok: true, text: `Signed in to ${who} as ${login.username}.` });
    });
  } catch (err) {
    if (!steps.length) {
      const text = friendly(err, profile);
      steps.push({
        ok: false,
        text: /refused the login/.test(text)
          ? `${who} refused the login for ${login.username}. Check the username and password (and that this device accepts that account).`
          : `${who}: ${text}`,
      });
    } else {
      steps.push({
        ok: false,
        text: `Signed in, but running "${config}" failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
    return { ok: false, steps };
  }
  const output = splitOutput(raw, [config]).get(config) ?? "";
  // The prompt the device showed: "core-1>" is user mode, "core-1#" is privileged.
  const prompt = screenLines(raw)
    .map((line) => line.match(/^([\w.()/:[\]-]+)([#>])\s*\S*/))
    .find(Boolean);
  if (profile.backup.refused.test(output)) {
    const userMode = profile.id === "cisco" && prompt?.[2] === ">";
    steps.push({
      ok: false,
      text: userMode
        ? `Signed in, but the account lands in user mode (${prompt![1]}>), where "${config}" is not allowed. Backups need the config: give the account privilege 15 (username … privilege 15), or a role that may read it.`
        : `Signed in, but the ${profile.kind} would not run "${config}". ${profile.backup.refusedHelp}`,
    });
    return { ok: false, steps };
  }
  const lines = output.split("\n").filter((line) => line.trim()).length;
  if (!lines) {
    steps.push({ ok: false, text: `Signed in, but "${config}" returned nothing.` });
    return { ok: false, steps };
  }
  steps.push({
    ok: true,
    text: `Can read the config ("${config}", ${lines} lines). Backups will work on this device.`,
  });
  return { ok: true, steps };
}
