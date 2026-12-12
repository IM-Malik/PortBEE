import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { PingSample, TraceHop } from "./parse";

const hostSchema = z.object({ host: z.string().trim().min(1).max(253) });
/** Advanced settings (Pro and Enterprise). */
const pingSchema = hostSchema.extend({
  size: z.number().int().min(0).max(9000).nullable().optional(),
  dontFragment: z.boolean().optional(),
});
const traceSchema = hostSchema.extend({
  maxHops: z.number().int().min(1).max(64).optional(),
  protocol: z.enum(["udp", "icmp", "tcp"]).optional(),
  port: z.number().int().min(1).max(65535).optional(),
});

async function requireAdvanced(used: boolean) {
  if (!used) return;
  const { requireFeature } = await import("../license/store.server");
  const { FEATURES } = await import("../edition");
  await requireFeature(FEATURES.advanced, "Ping and traceroute options");
}
const idSchema = z.object({ id: z.string().min(1).max(80) });

export const pingTarget = createServerFn({ method: "POST" })
  .validator(pingSchema)
  .handler(async ({ data }): Promise<PingSample> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("ping", "use");
    await requireAdvanced(
      (data.size !== null && data.size !== undefined) || Boolean(data.dontFragment),
    );
    const { pingOnce } = await import("./run.server");
    return pingOnce(data.host, { size: data.size, dontFragment: data.dontFragment });
  });

export const startTrace = createServerFn({ method: "POST" })
  .validator(traceSchema)
  .handler(async ({ data }): Promise<{ id: string }> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("ping", "use");
    await requireAdvanced(
      (data.maxHops !== undefined && data.maxHops !== 30) ||
        (data.protocol !== undefined && data.protocol !== "udp"),
    );
    const { startTrace: start } = await import("./run.server");
    return {
      id: start(data.host, { maxHops: data.maxHops, protocol: data.protocol, port: data.port }),
    };
  });

export const pollTrace = createServerFn({ method: "POST" })
  .validator(idSchema)
  .handler(async ({ data }): Promise<{ hops: TraceHop[]; done: boolean; error: string | null }> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("ping", "use");
    const { pollTrace: poll } = await import("./run.server");
    return poll(data.id);
  });

export const stopTrace = createServerFn({ method: "POST" })
  .validator(idSchema)
  .handler(async ({ data }): Promise<{ ok: true }> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("ping", "use");
    const { stopTrace: stop } = await import("./run.server");
    stop(data.id);
    return { ok: true };
  });
