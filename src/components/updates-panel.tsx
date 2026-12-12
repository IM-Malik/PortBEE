import {
  ArrowDownToLine,
  CheckCircle2,
  History,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Upload,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Panel } from "@/components/ui/panel";
import { friendlyError } from "@/lib/errors";
import type { Offer } from "@/lib/updates/offers";
import {
  checkForUpdates,
  downloadUpdate,
  getUpdates,
  goBackVersion,
  inspectUploadedUpdate,
  installUpdate,
  type Inspected,
  type UpdatesView,
} from "@/lib/updates/functions";
import { cn } from "@/lib/utils";
import { formatDateTime } from "@/lib/dates";
import { allows } from "@/lib/users/permissions";
import { useMe } from "@/lib/users/me";

type Busy = "check" | "download" | "upload" | "install" | "back" | null;

/** What to say when a step fails without a reason from the server. */
const updateFailed: Record<Exclude<Busy, null>, string> = {
  check: "Could not check for updates. Check the server can reach GitHub, then try again.",
  download: "Could not download the update. Try again, or upload the release file instead.",
  upload: "Could not upload the release file. Check it is the .tar.gz from the release page.",
  install: "Could not install the update. Nothing was changed; try again.",
  back: "Could not go back to the version before. Try again.",
};

/**
 * Settings → Updates (Updates & restart: View to look, Admin to install or go back): see what's new, and install it or go back, with no command
 * line. Every way in is the same: get the file (download or upload), see what it is, confirm,
 * install. PortBee checks that it is an official release before anything changes.
 */
export function UpdatesPanel() {
  const [view, setView] = useState<UpdatesView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [offers, setOffers] = useState<{
    offers: Offer[];
    error: string | null;
    checkedAt: string;
  } | null>(null);
  const [ready, setReady] = useState<Inspected | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [restoreData, setRestoreData] = useState(false);
  const [confirmBack, setConfirmBack] = useState(false);
  const [restarting, setRestarting] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const me = useMe();
  const canManage = allows(me.permissions, "updates", "manage");
  const isOwner = me.role === "owner";

  useEffect(() => {
    void getUpdates()
      .then(setView)
      .catch((err: unknown) => setError(friendlyError(err, "Could not load the updates page.")));
  }, []);

  // After an install or going back: wait for PortBee to come back, then reload into the new version.
  useEffect(() => {
    if (!restarting) return;
    let tries = 0;
    const timer = window.setInterval(() => {
      tries += 1;
      void fetch("/api/start", { cache: "no-store" })
        .then((res) => {
          if (res.ok && tries > 2) window.location.reload();
        })
        .catch(() => undefined);
      if (tries > 120) window.clearInterval(timer);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [restarting]);

  async function step<T>(which: Busy, work: () => Promise<T>, then: (result: T) => void) {
    setBusy(which);
    setError(null);
    try {
      then(await work());
    } catch (err) {
      setError(friendlyError(err, which ? updateFailed[which] : undefined));
    } finally {
      setBusy(null);
    }
  }

  async function upload(chosen: File) {
    await step(
      "upload",
      async () => {
        const res = await fetch("/api/update-file", {
          method: "POST",
          body: chosen,
          headers: { "content-type": "application/octet-stream" },
        });
        if (!res.ok) throw new Error(await res.text());
        return inspectUploadedUpdate();
      },
      (info) => {
        setReady(info);
        setConfirmed(false);
      },
    );
  }

  if (restarting) {
    return (
      <Panel title="Restarting">
        <p className="flex items-center gap-2 text-sm text-fg" aria-live="polite">
          <RefreshCw className="size-4 animate-spin text-accent" aria-hidden="true" />
          PortBee is restarting with version {restarting}. This page reloads by itself when it's
          back.
        </p>
      </Panel>
    );
  }
  if (!view) return <p className="text-sm text-muted">{error ?? "Loading…"}</p>;

  const official = view.build.state === "official";
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
      <div className="flex flex-col gap-5">
        <Panel title="This server">
          <div className="flex flex-col gap-3 text-sm">
            <p className="text-fg">
              PortBee <span className="font-semibold">{view.version}</span>
              {view.build.released ? (
                <span className="text-muted">, released {view.build.released}</span>
              ) : null}
              {official ? null : <span className="text-muted"> ({view.build.state} build)</span>}
            </p>
            {view.reason && !view.docker ? (
              <p className="rounded-md border border-idle/30 bg-idle/10 px-3 py-2 text-xs leading-relaxed text-idle">
                {view.reason}
              </p>
            ) : null}
            {canManage ? null : (
              <p className="text-xs leading-relaxed text-muted">
                Your role can see the version and check for updates, but not install them or go
                back.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={busy !== null}
                onClick={() => void step("check", checkForUpdates, setOffers)}
              >
                <RefreshCw className={cn(busy === "check" && "animate-spin")} aria-hidden="true" />
                {busy === "check" ? "Checking…" : "Check for updates"}
              </Button>
              {canManage && !view.docker ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy !== null || !view.updatable}
                  onClick={() => file.current?.click()}
                >
                  <Upload aria-hidden="true" />
                  {busy === "upload" ? "Uploading and checking…" : "Upload update file"}
                </Button>
              ) : null}
              <input
                ref={file}
                type="file"
                accept=".tar.gz,.tgz,application/gzip"
                className="hidden"
                onChange={(event) => {
                  const chosen = event.target.files?.[0];
                  event.target.value = "";
                  if (chosen) void upload(chosen);
                }}
              />
            </div>
            {view.docker ? (
              <p className="text-xs leading-relaxed text-muted">
                PortBee runs in Docker here ({view.docker}:{view.version}). It's updated by running
                the newer image: Check for updates shows each new version with the commands to run
                on the server. The data folder stays as it is, and a copy of it is made
                automatically the first time a new version starts.
              </p>
            ) : (
              <p className="text-xs leading-relaxed text-muted">
                Checking asks the PortBee releases page for the newest versions and sends nothing
                about this server. Without internet here, download the update file
                (portbee-&lt;version&gt;.tar.gz) on your computer and upload it.
              </p>
            )}
          </div>
        </Panel>

        {offers ? (
          <Panel title="Available">
            {offers.error ? (
              <p className="text-sm text-idle">{offers.error}</p>
            ) : offers.offers.length === 0 ? (
              <p className="flex items-center gap-2 text-sm text-fg">
                <CheckCircle2 className="size-4 text-up" aria-hidden="true" />
                You have the newest version.
              </p>
            ) : (
              <ul className="flex flex-col gap-4">
                {offers.offers.map((offer) => (
                  <li key={offer.version} className="flex flex-col gap-2">
                    <p className="text-sm font-semibold text-fg">
                      {offer.version}{" "}
                      <span className="font-normal text-muted">· {offer.released}</span>
                      {offer.kind === "line" ? (
                        <span className="ml-2 text-xs font-normal text-muted">
                          fix for the version you run (licensed customers)
                        </span>
                      ) : null}
                    </p>
                    {offer.notes ? (
                      <p className="whitespace-pre-line text-xs leading-relaxed text-muted">
                        {offer.notes}
                      </p>
                    ) : null}
                    {offer.covered ? null : (
                      <p className="text-xs text-idle">
                        Your license doesn't cover this version: after installing it, the Community
                        limits apply until you renew.
                      </p>
                    )}
                    {view.docker ? (
                      <DockerSteps image={view.docker} version={offer.version} />
                    ) : canManage ? (
                      <div>
                        <Button
                          type="button"
                          size="sm"
                          disabled={busy !== null || !view.updatable}
                          onClick={() =>
                            void step(
                              "download",
                              () => downloadUpdate({ data: { version: offer.version } }),
                              (info) => {
                                setReady(info);
                                setConfirmed(false);
                              },
                            )
                          }
                        >
                          <ArrowDownToLine aria-hidden="true" />
                          {busy === "download"
                            ? "Downloading and checking…"
                            : `Download ${offer.version}`}
                        </Button>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        ) : null}

        {ready ? (
          <Panel title={`Install PortBee ${ready.version}?`} className="border-accent">
            <div className="flex flex-col gap-3 text-sm">
              <p className="flex items-center gap-2 text-up">
                <CheckCircle2 className="size-4" aria-hidden="true" />
                Checked: an official PortBee release, {ready.version}, released {ready.released}.
              </p>
              {ready.notes ? (
                <p className="whitespace-pre-line text-xs leading-relaxed text-muted">
                  {ready.notes}
                </p>
              ) : null}
              <p className="text-xs leading-relaxed text-muted">
                PortBee copies its data first, switches to {ready.version}, and restarts. You can go
                back to {view.version} here afterwards. The copy (in updates/data-before, the last 3
                kept) holds everything in data/, including saved passwords and keys: back it up and
                guard it like data/ itself.
              </p>
              {ready.notNewer || ready.outsideLicense ? (
                <div className="rounded-md border border-idle/30 bg-idle/10 px-3 py-2 text-xs leading-relaxed text-idle">
                  <p className="flex items-start gap-2">
                    <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                    <span>
                      {ready.notNewer
                        ? `${ready.version} is not newer than the ${view.version} running now. `
                        : ""}
                      {ready.outsideLicense ?? ""}
                    </span>
                  </p>
                  <label className="mt-2 flex items-center gap-2 font-medium">
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(event) => setConfirmed(event.target.checked)}
                      className="size-3.5"
                    />
                    Install it anyway
                  </label>
                </div>
              ) : null}
              {!view.restartsItself ? (
                <p className="text-xs text-idle">
                  PortBee wasn't started with npm start, systemd or Docker, so it can't restart
                  itself: after installing, restart it to use {ready.version}.
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={
                    busy !== null ||
                    ((ready.notNewer || Boolean(ready.outsideLicense)) && !confirmed)
                  }
                  onClick={() =>
                    void step(
                      "install",
                      () => installUpdate({ data: { confirmed } }),
                      (result) => {
                        if (result.view) setView(result.view);
                        setReady(null);
                        if (result.restarting) setRestarting(result.installed);
                      },
                    )
                  }
                >
                  {busy === "install" ? "Installing…" : `Install ${ready.version}`}
                </Button>
                <Button type="button" variant="ghost" onClick={() => setReady(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          </Panel>
        ) : null}

        {error ? (
          <p className="rounded-md bg-down/10 px-3 py-2 text-sm text-down">{error}</p>
        ) : null}
      </div>

      <div className="flex flex-col gap-5">
        <Panel title="Go back">
          {view.docker ? (
            <div className="flex flex-col gap-2 text-xs leading-relaxed text-muted">
              <p>
                To go back, run the image of the version before, the same way as an update (for
                example {view.docker}:&lt;version&gt;). Your data stays.
              </p>
              <p>
                If a newer version already changed the data, put back the copy PortBee made when
                that version first started: it's in the data folder, under docker-backups.
              </p>
            </div>
          ) : view.previous ? (
            <div className="flex flex-col gap-3 text-sm">
              <p className="text-fg">
                The version before the last update,{" "}
                <span className="font-semibold">{view.previous.version}</span>, is kept.
              </p>
              {view.previous.hasData && !isOwner ? (
                <p className="text-xs leading-relaxed text-muted">
                  Only the owner can also put back the data from before the update.
                </p>
              ) : null}
              {view.previous.hasData && isOwner ? (
                <label className="flex items-start gap-2 text-xs leading-relaxed text-muted">
                  <input
                    type="checkbox"
                    checked={restoreData}
                    onChange={(event) => setRestoreData(event.target.checked)}
                    className="mt-0.5 size-3.5"
                  />
                  <span>
                    Also put back the data from before the update. What changed since then is set
                    aside, not deleted.
                  </span>
                </label>
              ) : null}
              {confirmBack ? (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-fg">
                    Go back to {view.previous.version}? PortBee restarts.
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() =>
                      void step(
                        "back",
                        () => goBackVersion({ data: { restoreData: isOwner && restoreData } }),
                        (result) => {
                          if (result.view) setView(result.view);
                          setConfirmBack(false);
                          if (result.restarting) setRestarting(result.now);
                        },
                      )
                    }
                  >
                    {busy === "back" ? "Going back…" : `Go back to ${view.previous.version}`}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setConfirmBack(false)}
                  >
                    Cancel
                  </Button>
                </div>
              ) : canManage ? (
                <div>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busy !== null || !view.updatable}
                    onClick={() => setConfirmBack(true)}
                  >
                    <RotateCcw aria-hidden="true" />
                    Go back to {view.previous.version}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-muted">
              After an update, the version before it is kept here, so you can go back to it.
            </p>
          )}
        </Panel>
        {view.history.length ? (
          <Panel
            title={
              <span className="flex items-center gap-2">
                <History className="size-4 text-accent" aria-hidden="true" />
                History
              </span>
            }
          >
            <ul className="flex flex-col gap-1.5 text-xs text-muted">
              {view.history.map((entry) => (
                <li key={`${entry.at}-${entry.to}`}>
                  {formatDateTime(entry.at)}: {entry.kind === "back" ? "went back" : "updated"} from{" "}
                  {entry.from} to {entry.to}
                  {entry.by ? ` (${entry.by})` : ""}
                </li>
              ))}
            </ul>
          </Panel>
        ) : null}
      </div>
    </div>
  );
}

/** In Docker: how to move to `version` (pull the image, recreate the container; the data stays). */
function DockerSteps({ image, version }: { image: string; version: string }) {
  const compose = "docker compose pull && docker compose up -d";
  const tagged = `${image}:${version}`;
  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-raised/40 px-3 py-2 text-xs leading-relaxed text-muted">
      <p>
        <span className="font-medium text-fg">With Docker Compose:</span> keep{" "}
        <code className="font-mono text-fg">{image}:latest</code> in docker-compose.yml, or set it
        to <code className="font-mono text-fg">{tagged}</code>, then run on the server:
      </p>
      <p className="flex items-center gap-2">
        <code className="rounded bg-raised px-2 py-1 font-mono text-fg">{compose}</code>
        <CopyButton value={compose} label="Copy the command" />
      </p>
      <p>
        <span className="font-medium text-fg">With docker run:</span> run{" "}
        <code className="font-mono text-fg">docker pull {tagged}</code>, then remove the container
        and start it again with the same command and the new version. Nothing in the data folder
        needs to change.
      </p>
    </div>
  );
}
