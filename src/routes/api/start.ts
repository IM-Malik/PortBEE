import { createFileRoute } from "@tanstack/react-router";

/**
 * Called once by `npm start` right after the server comes up: starts the scheduled-backup checker
 * and, on a new install, prints the one-time setup code. Safe to call again; it only says "ok".
 */
export const Route = createFileRoute("/api/start")({
  server: {
    handlers: {
      GET: async () => {
        const { ensureScheduler } = await import("@/lib/backups/scheduler.server");
        ensureScheduler();
        const { setupNeeded } = await import("@/lib/gate/session.server");
        await setupNeeded();
        return new Response("ok", { headers: { "content-type": "text/plain" } });
      },
    },
  },
});
