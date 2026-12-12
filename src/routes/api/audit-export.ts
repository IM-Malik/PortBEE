import { createFileRoute } from "@tanstack/react-router";

/**
 * Settings → Audit log → Export: the log as CSV (the last 30 days on Community), sent row by row as it is read, so a large
 * log is never held in the server's memory (audit E-8). Needs the audit log's view permission.
 */
export const Route = createFileRoute("/api/audit-export")({
  server: {
    handlers: {
      GET: async () => {
        const { requireArea } = await import("@/lib/gate/session.server");
        try {
          await requireArea("audit", "view");
        } catch (err) {
          return new Response(err instanceof Error ? err.message : "Not allowed.", { status: 403 });
        }
        const { auditCsvRows, auditCutoff } = await import("@/lib/audit/log.server");
        // The same entries the page shows: the last 30 days without a license that includes the audit log.
        const rows = auditCsvRows(await auditCutoff());
        const encoder = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode("﻿")); // so spreadsheets read it as UTF-8
          },
          async pull(controller) {
            try {
              // A few hundred rows per piece, not one tiny piece per row.
              let piece = "";
              for (let n = 0; n < 500; n++) {
                const next = await rows.next();
                if (next.done) {
                  if (piece) controller.enqueue(encoder.encode(piece));
                  controller.close();
                  return;
                }
                piece += next.value;
              }
              controller.enqueue(encoder.encode(piece));
            } catch (err) {
              controller.error(err);
            }
          },
          async cancel() {
            await rows.return(undefined);
          },
        });
        return new Response(body, {
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "cache-control": "no-store",
          },
        });
      },
    },
  },
});
