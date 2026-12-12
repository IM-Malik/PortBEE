#!/usr/bin/env node
/**
 * What `npm start` runs: starts PortBee (scripts/start.mjs) and starts it again when it asks to,
 * after an update or going back to an earlier version from Settings → Updates. Any other exit
 * (stopped, crashed) ends the launcher too, with the same code, so systemd or Docker see it.
 *
 * Under systemd, `node scripts/start.mjs` can be run directly with Restart=always: PortBee exits
 * with code 75 to be restarted, which systemd does just the same. Stop in Settings exits with 76,
 * which ends the launcher too (and the service has RestartPreventExitStatus=76).
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The exit code PortBee uses to ask for a restart (EX_TEMPFAIL). */
export const RESTART_CODE = 75;

const here = path.dirname(fileURLToPath(import.meta.url));
let child = null;
let stopping = false;

function start() {
  // The path is read each time: an update replaces the files under it.
  // PORTBEE_LAUNCHER tells PortBee it will be started again after an update.
  child = spawn(process.execPath, [path.join(here, "start.mjs"), ...process.argv.slice(2)], {
    stdio: "inherit",
    env: { ...process.env, PORTBEE_LAUNCHER: "1" },
  });
  child.on("exit", (code, signal) => {
    if (!stopping && code === RESTART_CODE) {
      console.log("[portbee] Restarting with the new version…");
      start();
      return;
    }
    process.exit(signal ? 1 : (code ?? 0));
  });
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    stopping = true;
    child?.kill(signal);
  });
}

start();
