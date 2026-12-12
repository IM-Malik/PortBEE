import { randomUUID } from "node:crypto";
import { saveRun, type StoredButton } from "./store.server.ts";
import { problemLines, runCommands, type ShellLogin } from "./shell.server.ts";
import {
  COMMAND_WAIT_STANDARD,
  type ButtonDeviceResult,
  type ButtonLogLine,
  type ButtonRun,
} from "./types.ts";
import { NO_LOGIN } from "../devices/logins.server.ts";

/**
 * Button runs in progress, kept in memory so the page can follow one live. A run keeps going if
 * the page is closed. When it ends it is saved in the button's history (see store.server.ts).
 */
type Live = ButtonRun & { controller: AbortController };

const MAX_LINES = 5000;

// The dev server can load this file twice (once per module graph); both must see the same runs.
const shared = globalThis as { __portbeeButtonRuns?: Map<string, Live> };
const live = (shared.__portbeeButtonRuns ??= new Map<string, Live>());

function friendly(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/authentication|All configured authentication methods failed/i.test(message))
    return "The device refused the login.";
  if (/ECONNREFUSED/.test(message)) return "Nothing answered on SSH (port 22).";
  if (/ENOTFOUND|EAI_AGAIN/.test(message)) return "That hostname could not be found.";
  if (/EHOSTUNREACH|ENETUNREACH|Timed out|ETIMEDOUT/i.test(message))
    return "The device did not answer in time.";
  return message;
}

/** The run going on for a button right now, if any. */
export function runningFor(buttonId: string): Live | null {
  return (
    [...live.values()].find((run) => run.buttonId === buttonId && run.state === "running") ?? null
  );
}

/**
 * Starts running a button on each of its devices in turn, and returns at once. `finished` is
 * told the run when it is over (to log it), and never rejects.
 */
export function startRun(
  button: StoredButton,
  /** One login for every device, or each device's own (its device login). */
  loginFor: ShellLogin | ((ip: string) => ShellLogin | null),
  by: string | null,
  finished?: (run: ButtonRun) => Promise<void>,
): { run: ButtonRun; done: Promise<void> } {
  if (runningFor(button.id))
    throw new Error(`"${button.name}" is already running. Wait for it to finish, or cancel it.`);
  const run: Live = {
    id: randomUUID(),
    buttonId: button.id,
    buttonName: button.name,
    by,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    state: "running",
    ok: 0,
    flagged: 0,
    total: button.devices.length,
    done: 0,
    current: null,
    log: [],
    next: 0,
    results: [],
    controller: new AbortController(),
  };
  live.set(run.id, run);
  const log = (level: ButtonLogLine["level"], text: string, device: string | null = null) => {
    if (run.log.length < MAX_LINES)
      run.log.push({ at: new Date().toISOString(), level, device, text });
  };
  const signal = run.controller.signal;

  const work = async () => {
    // Advanced settings: the button's own wait per command, while the license includes them.
    const { hasFeature } = await import("../license/store.server.ts");
    const { FEATURES } = await import("../edition.ts");
    const waitMs =
      (button.commandWait && (await hasFeature(FEATURES.advanced))
        ? button.commandWait
        : COMMAND_WAIT_STANDARD) * 1000;
    log(
      "info",
      `Running "${button.name}" on ${button.devices.length === 1 ? "1 device" : `${button.devices.length} devices`}, one after another.`,
    );
    for (const [index, device] of button.devices.entries()) {
      const name = device.name || device.ip;
      if (signal.aborted) {
        log(
          "warn",
          `Cancelled. ${button.devices.length - index} of ${button.devices.length} devices were skipped.`,
        );
        break;
      }
      run.current = name;
      run.done = index;
      let result: ButtonDeviceResult;
      try {
        const login = typeof loginFor === "function" ? loginFor(device.ip) : loginFor;
        if (!login) throw new Error(NO_LOGIN);
        log("info", `Connecting to ${device.ip} as ${login.username}…`, name);
        const output = await runCommands(
          device.ip,
          login,
          button.commands,
          signal,
          (step) => {
            run.done = index + (step + 1) / (button.commands.length + 1);
            log("info", `${step + 1}/${button.commands.length}  ${button.commands[step]}`, name);
          },
          waitMs,
        );
        const problems = problemLines(output);
        result = { name: device.name, ip: device.ip, ok: true, error: null, output, problems };
        if (problems.length) {
          log(
            "warn",
            `Done, but the device reported ${problems.length === 1 ? "an error" : `${problems.length} errors`}: ${problems[0]}`,
            name,
          );
        } else {
          log("ok", "Done.", name);
        }
      } catch (err) {
        const output = (err as { output?: string }).output ?? "";
        const error = signal.aborted ? "Cancelled." : friendly(err);
        result = { name: device.name, ip: device.ip, ok: false, error, output };
        log(
          signal.aborted ? "warn" : "error",
          signal.aborted ? "Cancelled while running." : `Failed: ${error}`,
          name,
        );
      }
      run.results.push(result);
      run.ok = run.results.filter((item) => item.ok).length;
      run.flagged = run.results.filter((item) => item.problems?.length).length;
      run.done = index + 1;
    }
  };

  const done = work()
    .then(() => {
      run.state = signal.aborted ? "cancelled" : "done";
    })
    .catch((err: unknown) => {
      run.state = signal.aborted ? "cancelled" : "failed";
      log("error", `The run stopped: ${friendly(err)}`);
    })
    .then(async () => {
      run.current = null;
      run.finishedAt = new Date().toISOString();
      if (run.state === "done") {
        const failed = run.total - run.ok;
        const flagged = run.flagged ?? 0;
        log(
          failed || flagged ? "warn" : "ok",
          `Finished: ${run.ok} done, ${failed} failed${flagged ? `, ${flagged} reported errors (check their output)` : ""}.`,
        );
      }
      run.next = run.log.length;
      const { controller: _controller, ...kept } = run;
      try {
        await saveRun(kept);
        await finished?.(kept);
      } catch (err) {
        console.error("[buttons] could not save a run:", err instanceof Error ? err.message : err);
      }
      // Kept a little longer in memory, so a page asking for the last lines still gets them.
      setTimeout(() => live.delete(run.id), 10 * 60_000).unref?.();
    });

  return { run: snapshot(run, 0)!, done };
}

function snapshot(run: Live, from: number): ButtonRun {
  const { controller: _controller, log, ...rest } = run;
  return { ...rest, log: log.slice(Math.max(0, from)), next: log.length };
}

/** A live run's state, with the log lines from index `from` on. */
export function liveRun(id: string, from = 0): ButtonRun | null {
  const run = live.get(id);
  return run ? snapshot(run, from) : null;
}

export function cancelRun(id: string): boolean {
  const run = live.get(id);
  if (!run || run.state !== "running") return false;
  run.controller.abort();
  return true;
}
