import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

const schema = z.object({ macs: z.array(z.string().max(40)).max(500) });

/** Returns vendor names keyed by the MAC as 12 uppercase hex digits. */
export const lookupVendors = createServerFn({ method: "POST" })
  .validator(schema)
  .handler(async ({ data }): Promise<Record<string, string | null>> => {
    const { requireUser } = await import("../gate/session.server");
    await requireUser();
    const { vendorsFor } = await import("./lookup.server");
    return vendorsFor(data.macs);
  });
