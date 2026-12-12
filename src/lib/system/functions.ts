import { createServerFn } from "@tanstack/react-start";
import type { Power } from "./power.server";

/** Whether Restart and Stop can work here (Updates & restart: View; pressing them needs Admin). */
export const getPower = createServerFn({ method: "GET" }).handler(async (): Promise<Power> => {
  const { requireArea } = await import("../gate/session.server");
  await requireArea("updates", "view");
  const { power } = await import("./power.server");
  return power();
});

/** Restarts PortBee. Every signed-in page reconnects once it's back. */
export const restartPortbee = createServerFn({ method: "POST" }).handler(
  async (): Promise<Power> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("updates", "manage");
    const { power, exitSoon, RESTART_CODE } = await import("./power.server");
    const now = power();
    if (!now.restart.ok) throw new Error(now.restart.reason!);
    const { audit } = await import("../audit/log.server");
    await audit("system.restart", "restarted PortBee from Settings");
    console.log("[portbee] Restarting (asked for in Settings).");
    exitSoon(RESTART_CODE);
    return now;
  },
);

/** Stops PortBee. It stays stopped until started again on the server. */
export const stopPortbee = createServerFn({ method: "POST" }).handler(async (): Promise<Power> => {
  const { requireArea } = await import("../gate/session.server");
  await requireArea("updates", "manage");
  const { power, exitSoon, STOP_CODE } = await import("./power.server");
  const now = power();
  if (!now.stop.ok) throw new Error(now.stop.reason!);
  const { audit } = await import("../audit/log.server");
  await audit("system.stop", "stopped PortBee from Settings");
  console.log(`[portbee] Stopping (asked for in Settings). Start it again with: ${now.startAgain}`);
  exitSoon(STOP_CODE);
  return now;
});
