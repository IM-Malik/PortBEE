import { createServerFn } from "@tanstack/react-start";
import { isIP } from "node:net";
import { z } from "zod";
import type { SubnetHostResult } from "./types";

const inputSchema = z.object({
  // IP addresses only (audit S-28): never a host name, and never something ping reads as an option.
  ips: z
    .array(
      z
        .string()
        .min(2)
        .max(45)
        .refine((ip) => isIP(ip) !== 0, "Only IP addresses can be scanned."),
    )
    .min(1)
    .max(32),
  username: z.string().max(80).optional(),
  password: z.string().max(200).optional(),
  /** Advanced settings (Pro and Enterprise): how addresses are found. */
  methods: z
    .object({
      icmp: z.boolean(),
      tcp: z.array(z.number().int().min(1).max(65535)).max(10),
      udp: z.array(z.number().int().min(1).max(65535)).max(10),
      arp: z.boolean(),
    })
    .optional(),
});

export const scanSubnetChunk = createServerFn({ method: "POST" })
  .validator(inputSchema)
  .handler(async ({ data }): Promise<SubnetHostResult[]> => {
    const { requireArea } = await import("../gate/session.server");
    const me = await requireArea("subnet", "use");
    const { scanIps } = await import("./scan.server");
    const { loginsForRun } = await import("../devices/logins.server");
    let methods = null;
    if (data.methods) {
      const { requireFeature } = await import("../license/store.server");
      const { FEATURES } = await import("../edition");
      await requireFeature(FEATURES.advanced, "Scan methods");
      const { cleanMethods } = await import("../scan/methods");
      methods = cleanMethods(data.methods);
    }
    return scanIps(data.ips, await loginsForRun(me, data), methods);
  });

/** The switches asked for ARP, for the note next to the ARP choice. */
export const getSubnetCoreSwitches = createServerFn({ method: "GET" }).handler(
  async (): Promise<{ name: string; ip: string }[]> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("subnet", "use");
    const { coreSwitches } = await import("../probe/switch-arp.server");
    return (await coreSwitches()).map((row) => ({ name: row.name, ip: row.ip }));
  },
);
