import { existsSync, readFileSync } from "node:fs";

/**
 * Restarting and stopping PortBee from Settings (Admin on Updates & restart).
 *
 * - Restart exits with code 75, the code the launcher (`npm start`), the systemd service and
 *   Docker already start PortBee again on (as after an update).
 * - Stop exits with code 76. The launcher passes it on and ends too; the systemd service has
 *   RestartPreventExitStatus=76, so it stays stopped instead of starting again by itself.
 *
 * Once stopped, PortBee can't be started from the page: the page says how to start it on the server.
 */
export const RESTART_CODE = 75;
export const STOP_CODE = 76;

export type Power = {
  restart: { ok: boolean; reason: string | null };
  stop: { ok: boolean; reason: string | null };
  /** How to start PortBee again on the server after Stop. */
  startAgain: string;
};

const unitFile = () => process.env.PORTBEE_UNIT_FILE ?? "/etc/systemd/system/portbee.service";

export function power(): Power {
  const systemd = Boolean(process.env.INVOCATION_ID);
  const docker =
    (process.env.PORTBEE_DOCKER === "1" || existsSync("/.dockerenv")) &&
    !process.env.PORTBEE_NOT_DOCKER;
  const launcher = Boolean(process.env.PORTBEE_LAUNCHER);
  const startAgain = systemd
    ? "sudo systemctl start portbee"
    : docker
      ? "docker start portbee (or docker compose up -d)"
      : `cd ${process.cwd()} && npm start`;

  const restart =
    systemd || docker || launcher
      ? { ok: true, reason: null }
      : {
          ok: false,
          reason:
            "PortBee was started directly, not with npm start or as a service, so it can't start itself again. Stop it and start it with npm start instead.",
        };

  let stop: Power["stop"] = { ok: true, reason: null };
  if (docker) {
    stop = {
      ok: false,
      reason:
        "In Docker, stop the container instead: docker stop portbee (or docker compose stop).",
    };
  } else if (systemd) {
    let unit = "";
    try {
      unit = readFileSync(unitFile(), "utf8");
    } catch {
      // Not readable: treated as an older service.
    }
    if (!new RegExp(`^RestartPreventExitStatus=.*\\b${STOP_CODE}\\b`, "m").test(unit)) {
      stop = {
        ok: false,
        reason:
          "The PortBee service was set up by an older installer and would start PortBee again by itself. Run the installer again (sudo ./scripts/install/install.sh) to update it, or stop it on the server: sudo systemctl stop portbee.",
      };
    }
  }
  return { restart, stop, startAgain };
}

/** After the answer has gone out: exit, so PortBee is started again (restart) or stays stopped. */
export function exitSoon(code: typeof RESTART_CODE | typeof STOP_CODE) {
  setTimeout(() => process.exit(code), 800).unref?.();
}
