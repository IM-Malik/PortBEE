import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { PortSecuritySwitch } from "./types";

// The switch list itself is read and saved in ../switches/functions.ts (shared with MAC Lookup).

const scanSchema = z.object({
  switches: z.array(z.string().trim().min(1).max(120)).min(1).max(200),
  /** A login typed for this run; without it, each switch's device login is used. */
  username: z.string().max(80).optional(),
  password: z.string().max(200).optional(),
});

export const checkPortSecurity = createServerFn({ method: "POST" })
  .validator(scanSchema)
  .handler(async ({ data }): Promise<{ switches: PortSecuritySwitch[] }> => {
    const { requireArea } = await import("../gate/session.server");
    const me = await requireArea("portsec", "use");
    const { loginsForRun } = await import("../devices/logins.server");
    const loginOf = await loginsForRun(me, data);
    const { requestSignal } = await import("../abort.server");
    const { scanPortSecurity } = await import("./scan.server");
    const { onlySavedSwitches } = await import("../switches/store.server");
    // Only switches in the saved list can be checked.
    const switches = await onlySavedSwitches(data.switches);
    const result = await scanPortSecurity(switches, loginOf, await requestSignal());
    const { audit } = await import("../audit/log.server");
    await audit(
      "switch.portsec",
      `${result.switches.map((row) => row.switchName || row.switchIp).join(", ")} (${data.username?.trim() ? `as ${data.username.trim()}` : "with device logins"})`,
    );
    return result;
  });
