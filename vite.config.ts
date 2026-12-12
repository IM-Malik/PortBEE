// Old PORTCURSE_* settings keep working in development too.
import "./scripts/legacy-env.mjs";
import type { Plugin } from "vite";
import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";

/**
 * Starts the scheduled-backup checker as soon as the server is up, so a scheduled backup runs
 * even if nobody has opened PortBee since the last restart. (Also started on the first request;
 * a lock file makes sure two copies never run a backup at the same time.)
 */
function backupSchedulerPlugin(): Plugin {
  return {
    name: "portbee:backup-scheduler",
    apply: "serve",
    configureServer(server) {
      server.httpServer?.once("listening", () => {
        server
          .ssrLoadModule("/src/lib/backups/scheduler.server.ts")
          .then((mod) => (mod as { ensureScheduler: () => void }).ensureScheduler())
          .catch((err: unknown) =>
            console.error("[backups] could not start the schedule checker:", err),
          );
      });
    },
  };
}

/**
 * Libraries mark their files "use client" for React Server Components, which PortBee does not use;
 * the bundler's note that the marker is dropped (and its timing report) is noise.
 */
function quietWarnings(
  warning: { code?: string; message: string },
  warn: (warning: never) => void,
) {
  if (warning.code === "MODULE_LEVEL_DIRECTIVE" || warning.code === "PLUGIN_TIMINGS") return;
  if (/debugName/.test(warning.message)) return;
  warn(warning as never);
}

// The dev server (npm run dev) listens on port 8080. For real use, build and run the production
// server instead: npm run build, then npm start (see README).
export default defineConfig(({ command, isPreview }) => ({
  server: {
    host: "0.0.0.0",
    port: 8080,
    strictPort: true,
    // `data/` holds runtime storage (ipam.json, macfind.json) that the server
    // rewrites on every save/scan. Vite treats a changed .json as a source
    // change and tells the browser to full-reload, which wiped the page back
    // to the first tab. Never watch it.
    watch: {
      ignored: ["**/data/**"],
    },
  },
  preview: {
    host: "127.0.0.1",
    port: 8081,
    strictPort: true,
  },
  resolve: { tsconfigPaths: true },
  build: {
    rollupOptions: {
      onwarn: quietWarnings,
    },
  },
  optimizeDeps: {
    exclude: ["ssh2", "cpu-features"],
  },
  ssr: {
    external: ["ssh2", "cpu-features"],
  },
  plugins: [
    backupSchedulerPlugin(),
    tailwindcss(),
    tanstackStart(),
    ...(command === "build" || isPreview
      ? [
          // A plain Node.js server in .output/server (run it with npm start).
          nitro({
            preset: "node-server",
            rolldownConfig: { onwarn: quietWarnings },
            // Security headers on every answer (audit S-31): no other site may show PortBee in a
            // frame (clickjacking), no type guessing, the address isn't sent to other sites, and
            // with HTTPS the browser keeps using HTTPS (browsers ignore HSTS over plain HTTP).
            routeRules: {
              "/**": {
                headers: {
                  "X-Frame-Options": "DENY",
                  "Content-Security-Policy": "frame-ancestors 'none'",
                  "X-Content-Type-Options": "nosniff",
                  "Referrer-Policy": "same-origin",
                  "Strict-Transport-Security": "max-age=31536000",
                },
              },
            },
          }),
        ]
      : []),
    viteReact(),
  ],
}));
