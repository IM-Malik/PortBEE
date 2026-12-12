import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { AuditEntry } from "./types";

export const listAudit = createServerFn({ method: "POST" })
  .validator(
    z.object({
      query: z.string().max(200).default(""),
      limit: z.number().int().min(1).max(5000).default(500),
    }),
  )
  .handler(async ({ data }): Promise<{ entries: AuditEntry[]; more: boolean; full: boolean }> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("audit", "view");
    const { auditCutoff, readAudit } = await import("./log.server");
    // Without a license that includes the audit log, only the last 30 days are shown.
    const since = await auditCutoff();
    return { ...(await readAudit(data.query, data.limit, since)), full: since === null };
  });
