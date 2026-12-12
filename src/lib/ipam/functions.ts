import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { IpamNet, IpamScanSettings, ScanRunResult, ScanSchedule } from "./types";
import type { CriticalInfo } from "./critical";

export const getIpam = createServerFn({ method: "GET" }).handler(async (): Promise<IpamNet[]> => {
  try {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("ipam", "view");
    const { loadNets } = await import("./store.server");
    const { nestAll } = await import("./nest");
    // Read-only: re-nesting is cheap, and writes happen on add/edit/scan.
    // (Writing here rewrote IPAM on every page view.)
    return nestAll(await loadNets());
  } catch (err) {
    // A broken data file is shown, not hidden as "no networks" (adding one would then wipe the rest).
    const { DataFileError } = await import("../files/json-file.server");
    if (err instanceof DataFileError) throw err;
    return [];
  }
});

const addSchema = z.object({
  cidr: z.string().trim().min(9).max(32),
  name: z.string().trim().max(80),
  vlan: z.string().trim().max(16),
  relation: z.enum(["none", "child", "parent"]),
  otherId: z.string().max(80).optional(),
});

export const addIpamNet = createServerFn({ method: "POST" })
  .validator(addSchema)
  .handler(async ({ data }): Promise<IpamNet[]> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("ipam", "manage");
    const { addNet } = await import("./actions.server");
    const nets = await addNet(data);
    const { audit } = await import("../audit/log.server");
    await audit(
      "ipam.add",
      [data.cidr, data.name, data.vlan ? `VLAN ${data.vlan}` : ""].filter(Boolean).join(" · "),
    );
    return nets;
  });

const editSchema = z.object({
  id: z.string().min(1).max(80),
  cidr: z.string().trim().min(9).max(32),
  name: z.string().trim().max(80),
  vlan: z.string().trim().max(16),
  parentId: z.string().max(80).nullable(),
});

export const updateIpamNet = createServerFn({ method: "POST" })
  .validator(editSchema)
  .handler(async ({ data }): Promise<IpamNet[]> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("ipam", "manage");
    const { updateNet } = await import("./actions.server");
    const nets = await updateNet(data);
    const { audit } = await import("../audit/log.server");
    await audit(
      "ipam.edit",
      [data.cidr, data.name, data.vlan ? `VLAN ${data.vlan}` : ""].filter(Boolean).join(" · "),
    );
    return nets;
  });

const idSchema = z.object({
  id: z.string().min(1).max(80),
  username: z.string().max(80).optional(),
  password: z.string().max(200).optional(),
});

export const deleteIpamNet = createServerFn({ method: "POST" })
  .validator(idSchema)
  .handler(async ({ data }): Promise<IpamNet[]> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("ipam", "manage");
    const { updateNets } = await import("./store.server");
    let gone: IpamNet | undefined;
    const saved = await updateNets((nets) => {
      gone = nets.find((row) => row.id === data.id);
      return nets
        .filter((row) => row.id !== data.id)
        .map((row) => (row.parentId === data.id ? { ...row, parentId: null } : row));
    });
    const { audit } = await import("../audit/log.server");
    if (gone) await audit("ipam.delete", [gone.cidr, gone.name].filter(Boolean).join(" · "));
    return saved;
  });

export const scanIpamNet = createServerFn({ method: "POST" })
  .validator(idSchema)
  .handler(async ({ data }): Promise<IpamNet> => {
    const { requireArea } = await import("../gate/session.server");
    const me = await requireArea("ipam", "use");
    const { requestSignal } = await import("../abort.server");
    const { scanNet } = await import("./scan.server");
    const { loginsForRun } = await import("../devices/logins.server");
    const net = await scanNet(data.id, await loginsForRun(me, data), await requestSignal());
    const { audit } = await import("../audit/log.server");
    await audit(
      "ipam.scan",
      `${net.cidr} · ${net.hosts.filter((host) => host.status === "up").length} up`,
    );
    return net;
  });

const ipSchema = z.string().regex(/^\d{1,3}(\.\d{1,3}){3}$/);

const addressSchema = z.object({
  id: z.string().min(1).max(80),
  ip: ipSchema,
  note: z.string().max(120),
  reserved: z.boolean(),
  critical: z.boolean().optional(),
});

export const setIpamAddress = createServerFn({ method: "POST" })
  .validator(addressSchema)
  .handler(async ({ data }): Promise<IpamNet[]> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("ipam", "use");
    const { loadNets } = await import("./store.server");
    const before = (await loadNets()).find((row) => row.id === data.id)?.addresses?.[data.ip];
    const { setAddress } = await import("./actions.server");
    const nets = await setAddress(data);
    const { audit } = await import("../audit/log.server");
    const entry = nets.find((row) => row.id === data.id)?.addresses?.[data.ip];
    if (
      (before?.note ?? "") !== (entry?.note ?? "") ||
      Boolean(before?.reserved) !== Boolean(entry?.reserved)
    ) {
      await audit(
        "ipam.address",
        `${data.ip}${data.reserved ? " · reserved" : ""}${data.note ? ` · ${data.note}` : " · note cleared"}`,
      );
    }
    if (Boolean(before?.critical) !== Boolean(entry?.critical)) {
      await audit(
        "ipam.critical",
        `${data.ip}: ${entry?.critical ? "marked critical" : "no longer critical, alerts stopped"}`,
      );
    }
    return nets;
  });

const importSchema = z.object({
  rows: z
    .array(
      z.object({
        cidr: z.string().trim().min(1).max(40),
        name: z.string().max(200),
        vlan: z.string().max(40),
      }),
    )
    .min(1)
    .max(2000),
});

export const importIpamNets = createServerFn({ method: "POST" })
  .validator(importSchema)
  .handler(
    async ({
      data,
    }): Promise<{
      nets: IpamNet[];
      added: number;
      skipped: { cidr: string; reason: string }[];
    }> => {
      const { requireArea } = await import("../gate/session.server");
      await requireArea("ipam", "manage");
      const { importNets } = await import("./actions.server");
      const result = await importNets(data.rows);
      const { audit } = await import("../audit/log.server");
      await audit("ipam.import", `${result.added} added, ${result.skipped.length} skipped`);
      return result;
    },
  );

const hostSchema = z.object({
  ip: ipSchema,
  status: z.enum(["up", "down"]),
  hostname: z.string().max(255).nullable(),
  mac: z.string().max(32).nullable(),
  seenAt: z.string().max(40),
  lastUpAt: z.string().max(40).nullable().optional(),
});

const restoreSchema = z.object({
  nets: z
    .array(
      z.object({
        id: z.string().min(1).max(80),
        cidr: z.string().min(9).max(32),
        name: z.string().max(80),
        vlan: z.string().max(16),
        parentId: z.string().max(80).nullable(),
        scannedAt: z.string().max(40).nullable(),
        hosts: z.array(hostSchema).max(5000),
        addresses: z
          .record(
            ipSchema,
            z.object({
              note: z.string().max(120),
              reserved: z.boolean(),
              critical: z.boolean().optional(),
            }),
          )
          .optional(),
        changes: z
          .object({
            since: z.string().max(40),
            appeared: z.array(ipSchema).max(5000),
            disappeared: z.array(ipSchema).max(5000),
          })
          .nullable()
          .optional(),
      }),
    )
    .max(5000),
});

export const restoreIpam = createServerFn({ method: "POST" })
  .validator(restoreSchema)
  .handler(async ({ data }): Promise<IpamNet[]> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("ipam", "manage");
    const { restoreNets } = await import("./actions.server");
    const nets = await restoreNets(data.nets);
    const { audit } = await import("../audit/log.server");
    await audit("ipam.restore", `${nets.length} subnets`);
    return nets;
  });

// Scheduled scans: anyone signed in can see them; admins make, change and run them.

export const getScanSchedules = createServerFn({ method: "GET" }).handler(
  async (): Promise<{ schedules: ScanSchedule[]; running: string | null }> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("ipam", "view");
    const { loadSchedules, runningSchedule } = await import("./schedule.server");
    return { schedules: await loadSchedules(), running: runningSchedule() };
  },
);

const timeSchema = z.string().regex(/^\d{2}:\d{2}$/);
const everySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("hours"),
    hours: z.union([
      z.literal(1),
      z.literal(2),
      z.literal(3),
      z.literal(4),
      z.literal(6),
      z.literal(8),
      z.literal(12),
    ]),
    minute: z.number().int().min(0).max(59),
  }),
  z.object({ kind: z.literal("daily"), time: timeSchema }),
  z.object({
    kind: z.literal("weekly"),
    weekday: z.number().int().min(0).max(6),
    time: timeSchema,
  }),
]);

export const saveScanSchedule = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: z.string().max(80).optional(),
      name: z.string().max(80),
      subnetIds: z.array(z.string().max(80)).max(5000),
      every: everySchema,
      enabled: z.boolean(),
    }),
  )
  .handler(async ({ data }): Promise<ScanSchedule> => {
    const { requireArea } = await import("../gate/session.server");
    const by = await requireArea("ipam", "manage");
    const { saveSchedule } = await import("./schedule.server");
    const { describeEvery } = await import("./schedule-time");
    const saved = await saveSchedule(data, by);
    const { audit } = await import("../audit/log.server");
    await audit(
      "ipam.schedule",
      `${data.id ? "Changed" : "Made"} "${saved.name}": ${saved.subnetIds.length} subnet${saved.subnetIds.length === 1 ? "" : "s"}, ${describeEvery(saved.every).toLowerCase()}, ${saved.enabled ? "on" : "off"}`,
    );
    return saved;
  });

export const setScanScheduleEnabled = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(1).max(80), enabled: z.boolean() }))
  .handler(async ({ data }): Promise<ScanSchedule> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("ipam", "manage");
    const { setScheduleEnabled } = await import("./schedule.server");
    const saved = await setScheduleEnabled(data.id, data.enabled);
    const { audit } = await import("../audit/log.server");
    await audit("ipam.schedule", `Switched "${saved.name}" ${data.enabled ? "on" : "off"}`);
    return saved;
  });

export const deleteScanSchedule = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(1).max(80) }))
  .handler(async ({ data }): Promise<void> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("ipam", "manage");
    const { deleteSchedule } = await import("./schedule.server");
    const gone = await deleteSchedule(data.id);
    const { audit } = await import("../audit/log.server");
    await audit("ipam.schedule", `Deleted "${gone.name}"`);
  });

export const runScanScheduleNow = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(1).max(80) }))
  .handler(async ({ data }): Promise<ScanRunResult> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("ipam", "use");
    const { loadSchedules, runSchedule } = await import("./schedule.server");
    const schedule = (await loadSchedules()).find((row) => row.id === data.id);
    if (!schedule) throw new Error("That schedule is gone.");
    return runSchedule(schedule, "manual");
  });

// ---- Scan methods (Advanced settings, Pro and Enterprise) -----------------------------------

const methodsSchema = z.object({
  icmp: z.boolean(),
  tcp: z.array(z.number().int().min(1).max(65535)).max(10),
  udp: z.array(z.number().int().min(1).max(65535)).max(10),
  arp: z.boolean(),
});

export const getIpamScanSettings = createServerFn({ method: "GET" }).handler(
  async (): Promise<IpamScanSettings> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("ipam", "view");
    const { loadDefaultMethods } = await import("./settings.server");
    const { hasFeature } = await import("../license/store.server");
    const { FEATURES } = await import("../edition");
    const { coreSwitches } = await import("../probe/switch-arp.server");
    return {
      methods: await loadDefaultMethods(),
      licensed: await hasFeature(FEATURES.advanced),
      core: (await coreSwitches()).map((row) => ({ name: row.name, ip: row.ip })),
    };
  },
);

/** The default for every network without its own methods. */
export const saveIpamDefaultMethods = createServerFn({ method: "POST" })
  .validator(methodsSchema)
  .handler(async ({ data }): Promise<IpamScanSettings> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("ipam", "manage");
    const { requireFeature } = await import("../license/store.server");
    const { FEATURES } = await import("../edition");
    await requireFeature(FEATURES.advanced, "Scan methods");
    const { saveDefaultMethods } = await import("./settings.server");
    const { describeMethods } = await import("../scan/methods");
    const saved = await saveDefaultMethods(data);
    const { audit } = await import("../audit/log.server");
    await audit("ipam.methods", `Default: ${describeMethods(saved)}`);
    return getIpamScanSettings();
  });

/** One network's own methods, or null to use the default again. */
export const setIpamNetMethods = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(1).max(80), methods: methodsSchema.nullable() }))
  .handler(async ({ data }): Promise<IpamNet[]> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("ipam", "manage");
    const { requireFeature } = await import("../license/store.server");
    const { FEATURES } = await import("../edition");
    await requireFeature(FEATURES.advanced, "Scan methods");
    const { cleanMethods, describeMethods } = await import("../scan/methods");
    const { updateNets } = await import("./store.server");
    const { requireUnlocked } = await import("./actions.server");
    const methods = data.methods ? cleanMethods(data.methods) : null;
    let cidr = "";
    const saved = await updateNets(async (nets) => {
      const net = nets.find((row) => row.id === data.id);
      if (!net) throw new Error("That network is gone. Reload the page.");
      await requireUnlocked(nets, data.id);
      cidr = net.cidr;
      return nets.map((row) => (row.id === data.id ? { ...row, methods } : row));
    });
    const { audit } = await import("../audit/log.server");
    await audit(
      "ipam.methods",
      `${cidr}: ${methods ? describeMethods(methods) : "the IPAM default"}`,
    );
    const { nestAll } = await import("./nest");
    return nestAll(saved);
  });

// ---- Critical devices (Advanced settings, Pro and Enterprise) --------------------------------

export const getCriticalInfo = createServerFn({ method: "GET" }).handler(
  async (): Promise<CriticalInfo> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("ipam", "view");
    const { loadCriticalCheck } = await import("./settings.server");
    const { criticalDevices } = await import("./critical.server");
    const { hasFeature } = await import("../license/store.server");
    const { FEATURES } = await import("../edition");
    const { alertInfo } = await import("../renewals/alerts.server");
    const alerts = await alertInfo();
    return {
      check: await loadCriticalCheck(),
      licensed: await hasFeature(FEATURES.advanced),
      webhook: { configured: alerts.configured, kind: alerts.kind, on: alerts.on },
      devices: await criticalDevices(),
    };
  },
);

export const saveIpamCriticalCheck = createServerFn({ method: "POST" })
  .validator(
    z.object({
      method: z.enum(["icmp", "tcp"]),
      port: z.number().int().min(1).max(65535),
      everyMinutes: z.number().int().min(1).max(1440),
      failures: z.number().int().min(1).max(20),
    }),
  )
  .handler(async ({ data }): Promise<CriticalInfo> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("ipam", "manage");
    const { requireFeature } = await import("../license/store.server");
    const { FEATURES } = await import("../edition");
    await requireFeature(FEATURES.advanced, "Critical devices");
    const { saveCriticalCheck } = await import("./settings.server");
    const { describeCriticalCheck } = await import("./critical");
    const saved = await saveCriticalCheck(data);
    const { audit } = await import("../audit/log.server");
    await audit("ipam.critical", `Checks: ${describeCriticalCheck(saved)}`);
    return getCriticalInfo();
  });
