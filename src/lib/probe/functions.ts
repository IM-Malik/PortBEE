import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { HostProbeResult } from "./types";

const inputSchema = z.object({
  inputs: z.array(z.string().trim().min(1).max(300)).min(1).max(8),
});

export const probeHosts = createServerFn({ method: "POST" })
  .validator(inputSchema)
  .handler(async ({ data }): Promise<HostProbeResult[]> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("hosts", "use");
    const { runProbe } = await import("./probe.server");
    return Promise.all(data.inputs.map((input) => runProbe(input)));
  });
