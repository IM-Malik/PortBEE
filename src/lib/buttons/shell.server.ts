import type { Client } from "ssh2";
import { screenLines } from "../backups/run.server.ts";
import { connectSwitch } from "../ssh/options.ts";

/**
 * Types commands into any device's SSH shell, one at a time, exactly as written: a switch,
 * a firewall, a controller or a server. Nothing is added or changed (no paging command, no
 * "enable", no "exit"); the button's own commands say what the device needs.
 */

// The end of a prompt: "core-1#", "core-1(config)#", "fw01 $", "user@host:~$", "[admin@mt] >".
const PROMPT = /[#>$%\]]\s?$/;
// A pager waiting for a key: "--More--", " --More-- ", "<--- More --->", "Press any key to continue".
const PAGER = /(--\s?more\s?--|<-+\s?more\s?-+>|press any key to continue)[^\n]*$/i;

/** How long output must pause at a prompt before the next command is sent. */
const SETTLE_MS = 400;
/** A command whose output paused this long without a prompt (a question, a slow command) moves on. */
const QUIET_MS = 8000;
/** The most one command may take. */
const COMMAND_MS = 120_000;
const MAX_OUTPUT = 400_000;

export type ShellLogin = { username: string; password: string };

/**
 * Lines in which a device says a command failed, across common CLIs: Cisco IOS/NX-OS/ASA
 * ("% Invalid input", "% Incomplete command", "ERROR: …"), FortiOS ("Command fail", "command parse
 * error"), ArubaOS/Junos ("unknown command", "syntax error"), and shells ("command not found").
 */
const PROBLEM =
  /^\s*(%\s*(invalid|incomplete|ambiguous|unknown|unrecognized|error|bad|not allowed)\b.*|(error|err):\s.*|.*\b(command fail|command parse error|unknown command|invalid command|syntax error|command not found|permission denied|access denied)\b.*)$/i;

/** The device's own error lines in its output, at most 20. */
export function problemLines(output: string): string[] {
  return output
    .split("\n")
    .filter((line) => PROBLEM.test(line))
    .map((line) => line.trim())
    .slice(0, 20);
}

/**
 * Connects, waits for the first prompt, sends each command once the one before has finished,
 * and returns what the device printed, as a terminal would show it. `onCommand` is told before
 * each command is sent.
 */
export async function runCommands(
  ip: string,
  login: ShellLogin,
  commands: string[],
  signal?: AbortSignal,
  onCommand?: (index: number) => void,
  commandMs = COMMAND_MS,
): Promise<string> {
  const conn = await connectSwitch(ip, login.username, login.password, 10000);
  const onAbort = () => conn.end();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await session(conn, commands, signal, onCommand, commandMs);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    conn.end();
  }
}

function session(
  conn: Client,
  commands: string[],
  signal?: AbortSignal,
  onCommand?: (index: number) => void,
  commandMs = COMMAND_MS,
): Promise<string> {
  // A long command (a slow "show tech-support") may also pause longer before its prompt comes back.
  const quietMs = Math.max(QUIET_MS, Math.min(30_000, commandMs / 10));
  return new Promise((resolve, reject) => {
    conn.shell({ term: "vt100", cols: 200, rows: 1000 }, (err, stream) => {
      if (err) {
        reject(err);
        return;
      }
      let out = "";
      let next = 0;
      let finished = false;
      let settle: ReturnType<typeof setTimeout> | null = null;
      let quiet: ReturnType<typeof setTimeout> | null = null;
      let limit: ReturnType<typeof setTimeout> | null = null;

      const clear = () => {
        for (const timer of [settle, quiet, limit]) if (timer) clearTimeout(timer);
        settle = quiet = limit = null;
      };
      const finish = (error?: Error) => {
        if (finished) return;
        finished = true;
        clear();
        stream.end();
        const text = screenLines(out).join("\n").replace(/\n+$/, "");
        if (error) reject(Object.assign(error, { output: text }));
        else resolve(text);
      };
      // The device is ready for more: send the next command, or end when all are sent.
      const ready = () => {
        clear();
        if (signal?.aborted) return finish(new Error("Cancelled."));
        if (next >= commands.length) return finish();
        const index = next++;
        onCommand?.(index);
        stream.write(`${commands[index]}\n`);
        limit = setTimeout(
          () =>
            finish(
              new Error(
                `"${commands[index]}" did not finish within ${commandMs / 1000} seconds. A button can wait longer: its Advanced settings.`,
              ),
            ),
          commandMs,
        );
        quiet = setTimeout(ready, quietMs);
      };
      const waitForPrompt = () => {
        if (settle) clearTimeout(settle);
        settle = setTimeout(() => {
          if (PROMPT.test(out.slice(-80))) ready();
        }, SETTLE_MS);
        if (quiet) clearTimeout(quiet);
        quiet = setTimeout(ready, quietMs);
      };

      stream.on("data", (chunk: Buffer) => {
        if (out.length < MAX_OUTPUT) out += chunk.toString();
        if (PAGER.test(out.slice(-120))) {
          stream.write(" ");
          return;
        }
        waitForPrompt();
      });
      stream.stderr?.on("data", (chunk: Buffer) => {
        if (out.length < MAX_OUTPUT) out += chunk.toString();
      });
      // The device closed the session (after an "exit" or "logout" in the commands, say).
      stream.on("close", () => {
        if (finished) return;
        if (next < commands.length)
          finish(new Error(`The device closed the session before "${commands[next]}".`));
        else finish();
      });
      // Some devices print nothing until a key is pressed; start anyway after a moment.
      quiet = setTimeout(ready, 3000);
    });
  });
}
