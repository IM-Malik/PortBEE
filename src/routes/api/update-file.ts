import { createFileRoute } from "@tanstack/react-router";

/**
 * Settings → Updates → Upload update file: the browser sends the .tar.gz as the request body. It is
 * only saved here; checking it and installing are separate steps on the page. Needs Admin on Updates & restart.
 */
export const Route = createFileRoute("/api/update-file")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { requireArea } = await import("@/lib/gate/session.server");
        try {
          await requireArea("updates", "manage");
          const { installation } = await import("@/lib/updates/updater.server");
          const here = installation();
          if (!here.updatable)
            return new Response(here.reason ?? "Not updatable here.", { status: 409 });
        } catch (err) {
          return new Response(err instanceof Error ? err.message : "Not allowed.", { status: 403 });
        }
        const { fromOwnPage } = await import("@/lib/updates/origin");
        if (!fromOwnPage(request.headers))
          return new Response("Upload the file from PortBee's own Updates page.", { status: 403 });
        const { MAX_UPDATE_BYTES, saveIncomingStream } =
          await import("@/lib/updates/updater.server");
        const size = Number(request.headers.get("content-length") ?? "0");
        if (size > MAX_UPDATE_BYTES)
          return new Response("That file is far bigger than a PortBee release.", { status: 413 });
        if (!request.body) return new Response("The file was empty.", { status: 400 });
        try {
          // Written to disk as it arrives, with the size limit enforced however it is sent (S-23, E-11).
          await saveIncomingStream(request.body);
        } catch (err) {
          return new Response(err instanceof Error ? err.message : "The upload failed.", {
            status: 400,
          });
        }
        return new Response("ok", { headers: { "content-type": "text/plain" } });
      },
    },
  },
});
