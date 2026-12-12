import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { RetentionCounts, RetentionSettings } from "./types";

const days = z.number().int().min(1).max(3650).nullable();
const periods = z.object({
  backupDays: days,
  auditDays: days,
  storageBackupDays: days,
  storageAuditDays: days,
});

export const getRetention = createServerFn({ method: "GET" }).handler(
  async (): Promise<RetentionSettings> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("storage", "view");
    const { loadRetention } = await import("./retention.server");
    return loadRetention();
  },
);

/** How much the given periods would delete right now, shown before saving. */
export const previewRetention = createServerFn({ method: "POST" })
  .validator(periods)
  .handler(async ({ data }): Promise<RetentionCounts> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("storage", "view");
    const { previewRetention: preview } = await import("./retention.server");
    return preview(data);
  });

export const saveRetention = createServerFn({ method: "POST" })
  .validator(periods)
  .handler(async ({ data }): Promise<{ settings: RetentionSettings; removed: RetentionCounts }> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("storage", "manage");
    const { audit } = await import("../audit/log.server");
    const { retentionLabel } = await import("./types");
    // Recorded before anything is deleted, so the log keeps who shortened it even if this removes old entries.
    await audit(
      "retention.settings",
      `Config Backups: ${retentionLabel(data.backupDays).toLowerCase()} here, ${retentionLabel(data.storageBackupDays).toLowerCase()} on storage; audit log: ${retentionLabel(data.auditDays).toLowerCase()} here, ${retentionLabel(data.storageAuditDays).toLowerCase()} on storage`,
    );
    const { saveRetention: save } = await import("./retention.server");
    return save(data);
  });
