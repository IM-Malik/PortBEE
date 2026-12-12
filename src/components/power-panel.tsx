import { Power, RefreshCw, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Panel } from "@/components/ui/panel";
import { friendlyError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { getPower, restartPortbee, stopPortbee } from "@/lib/system/functions";
import type { Power as PowerView } from "@/lib/system/power.server";
import { allows } from "@/lib/users/permissions";
import { useMe } from "@/lib/users/me";

type Asking = "restart" | "stop" | null;

/**
 * Settings → Updates: restart or stop PortBee, each after a confirmation. Needs Admin on
 * Updates & restart (the built-in Admin has it; a custom role can leave it out).
 */
export function PowerPanel() {
  const [view, setView] = useState<PowerView | null>(null);
  const [asking, setAsking] = useState<Asking>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<"restarting" | "stopped" | null>(null);
  // Still not back after three minutes: say what to do instead of spinning forever.
  const [slow, setSlow] = useState(false);
  const canManage = allows(useMe().permissions, "updates", "manage");

  useEffect(() => {
    void getPower()
      .then(setView)
      .catch((err: unknown) =>
        setError(friendlyError(err, "Could not load the restart and stop settings.")),
      );
  }, []);

  // After Restart: wait for PortBee to come back, then reload the page.
  useEffect(() => {
    if (state !== "restarting") return;
    let tries = 0;
    const timer = window.setInterval(() => {
      tries += 1;
      void fetch("/api/start", { cache: "no-store" })
        .then((res) => {
          if (res.ok && tries > 2) window.location.reload();
        })
        .catch(() => undefined);
      if (tries > 120) {
        window.clearInterval(timer);
        setSlow(true);
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [state]);

  async function go(which: "restart" | "stop") {
    setBusy(true);
    setError(null);
    try {
      await (which === "restart" ? restartPortbee() : stopPortbee());
      setState(which === "restart" ? "restarting" : "stopped");
    } catch (err) {
      setError(
        friendlyError(
          err,
          which === "restart"
            ? "Could not restart PortBee. Try again, or restart it on the server."
            : "Could not stop PortBee. Try again, or stop it on the server.",
        ),
      );
    } finally {
      setBusy(false);
      setAsking(null);
    }
  }

  if (state === "restarting") {
    return (
      <Panel title="Restart or stop PortBee">
        <p className="flex items-center gap-2 text-sm text-fg" aria-live="polite">
          <RefreshCw className="size-4 animate-spin text-accent" aria-hidden="true" />
          PortBee is restarting. This page reloads by itself when it&apos;s back.
        </p>
        {slow ? (
          <p className="mt-2 text-sm text-muted" role="status">
            It hasn&apos;t come back after three minutes. Reload this page to try again, or check it
            on the server ({view?.startAgain ?? "sudo systemctl status portbee"}).
          </p>
        ) : null}
      </Panel>
    );
  }
  if (state === "stopped" && view) {
    return (
      <Panel title="Restart or stop PortBee">
        <div className="flex flex-col gap-2 text-sm" aria-live="polite">
          <p className="font-medium text-fg">PortBee is stopped.</p>
          <p className="text-muted">
            It can&apos;t be started from this page. To start it again, run this on the server:
          </p>
          <p className="flex items-center gap-2">
            <code className="rounded bg-raised px-2 py-1 font-mono text-xs text-fg">
              {view.startAgain}
            </code>
            <CopyButton value={view.startAgain} label="Copy the command" />
          </p>
        </div>
      </Panel>
    );
  }
  if (!view) {
    return error ? (
      <Panel title="Restart or stop PortBee">
        <p className="text-xs text-down">{error}</p>
      </Panel>
    ) : null;
  }

  return (
    <Panel title="Restart or stop PortBee">
      <div className="flex flex-col gap-3 text-sm">
        <p className="text-xs leading-relaxed text-muted">
          Restart starts PortBee again a few seconds later; everyone stays signed in. Stop ends it
          until it&apos;s started again on the server. Scans, backups and checks that are running
          are cut short either way.
        </p>
        {canManage ? null : (
          <p className="text-xs text-muted">Your role can't restart or stop PortBee.</p>
        )}
        <div className={cn("flex flex-wrap items-start gap-2", !canManage && "hidden")}>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy || !view.restart.ok}
            whyDisabled={view.restart.reason}
            onClick={() => setAsking("restart")}
          >
            <RotateCw aria-hidden="true" />
            Restart PortBee
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy || !view.stop.ok}
            whyDisabled={view.stop.reason}
            onClick={() => setAsking("stop")}
          >
            <Power aria-hidden="true" />
            Stop PortBee
          </Button>
        </div>
        {asking ? (
          <div className="flex flex-col gap-2 rounded-md border border-border bg-raised px-3 py-2">
            <p className="text-xs leading-relaxed text-fg">
              {asking === "restart"
                ? "Restart PortBee now? Pages show it as unavailable for a few seconds."
                : `Stop PortBee now? Nobody can use it until it's started again on the server with: ${view.startAgain}`}
            </p>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant={asking === "stop" ? "destructive" : "default"}
                disabled={busy}
                onClick={() => void go(asking)}
              >
                {asking === "restart" ? "Restart" : "Stop"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setAsking(null)}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : null}
        {error ? <p className="text-xs text-down">{error}</p> : null}
      </div>
    </Panel>
  );
}
