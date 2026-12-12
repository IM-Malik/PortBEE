import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { SwitchSearch } from "./types";

// The switch list itself is read and saved in ../switches/functions.ts (shared with Port security).

// Each switch is signed into with its device login (Devices page), unless a login is typed in the
// bar for this search: that one travels with the search, is used on every switch, and is never saved.
const searchSchema = z.object({
  macs: z.string().trim().min(1).max(8000),
  username: z.string().max(80).optional(),
  password: z.string().max(200).optional(),
  switches: z.array(z.string().trim().min(1).max(120)).max(200).optional(),
  /** Advanced settings: switches asked at the same time (1, 5, 10 or 20). */
  atOnce: z.union([z.literal(1), z.literal(5), z.literal(10), z.literal(20)]).optional(),
});

export const findMacOnSwitches = createServerFn({ method: "POST" })
  .validator(searchSchema)
  .handler(async ({ data }): Promise<{ switches: SwitchSearch[] }> => {
    const { requireArea } = await import("../gate/session.server");
    const me = await requireArea("find", "use");
    const { loginsForRun } = await import("../devices/logins.server");
    const loginOf = await loginsForRun(me, data);
    const { requestSignal } = await import("../abort.server");
    const { searchMac } = await import("./search.server");
    const { onlySavedSwitches } = await import("../switches/store.server");
    // Only switches in the saved list can be searched.
    const switches = data.switches?.length ? await onlySavedSwitches(data.switches) : undefined;
    const { SWITCHES_AT_ONCE } = await import("./types");
    if (data.atOnce && data.atOnce !== SWITCHES_AT_ONCE) {
      const { requireFeature } = await import("../license/store.server");
      const { FEATURES } = await import("../edition");
      await requireFeature(FEATURES.advanced, "Choosing how many switches to ask at once");
    }
    const result = await searchMac(
      data.macs,
      loginOf,
      switches,
      await requestSignal(),
      data.atOnce ?? SWITCHES_AT_ONCE,
    );
    const { audit } = await import("../audit/log.server");
    const macCount = data.macs.split(/[\s,;]+/).filter(Boolean).length;
    await audit(
      "switch.lookup",
      `${macCount} MAC${macCount === 1 ? "" : "s"} on ${result.switches.map((row) => row.switchName || row.switchIp).join(", ")} (${data.username?.trim() ? `as ${data.username.trim()}` : "with device logins"})`,
    );
    return result;
  });
