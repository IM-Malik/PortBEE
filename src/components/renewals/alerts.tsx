import { BellOff, Send } from "lucide-react";
import { useState, type FormEvent } from "react";
import { LockedNote } from "@/components/locked-note";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { Status } from "@/components/ui/status";
import { setRenewalBanner, setRenewalWebhook, testRenewalWebhook } from "@/lib/renewals/functions";
import { BANNER_DAY_CHOICES } from "@/lib/renewals/logic";
import type { AlertInfo, RenewalsView } from "@/lib/renewals/types";
import { FEATURES } from "@/lib/edition";
import { errorText } from "@/lib/renewals/format";
import { formatDateTime } from "@/lib/dates";

const KIND_NAME = { teams: "Microsoft Teams", slack: "Slack", other: "a webhook" } as const;

export function AlertsPanel({
  alerts,
  canEdit,
  onChanged,
}: {
  alerts: AlertInfo;
  canEdit: boolean;
  onChanged: (view: RenewalsView) => void;
}) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState<"save" | "test" | "off" | "banner" | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function run(
    kind: "save" | "test" | "off" | "banner",
    job: () => Promise<RenewalsView>,
    done: string,
  ) {
    setBusy(kind);
    setMessage(null);
    try {
      onChanged(await job());
      setMessage({ ok: true, text: done });
      if (kind === "save") setUrl("");
    } catch (err) {
      setMessage({ ok: false, text: errorText(err, "Could not send that. Try again.") });
    } finally {
      setBusy(null);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    void run(
      "save",
      () => setRenewalWebhook({ data: { url: url.trim() } }),
      "Saved. Press Send test message to check it reaches the channel.",
    );
  }

  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_22rem]">
      <Panel title="Banner in PortBee" className="xl:col-span-2">
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5 text-sm text-muted">
            <p>A banner at the top of every page when a certificate or license ends soon.</p>
            <ul className="list-disc space-y-0.5 pl-5 text-xs">
              <li>People who can open Certs &amp; Licenses see which ones.</li>
              <li>Everyone else sees how many, and that someone needs to renew them.</li>
              <li>Each person can dismiss it until something changes.</li>
            </ul>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <label className="flex items-center gap-2 text-fg">
              <input
                type="checkbox"
                className="size-4"
                checked={alerts.banner.on}
                disabled={!canEdit || busy !== null}
                onChange={(event) =>
                  void run(
                    "banner",
                    () =>
                      setRenewalBanner({
                        data: { on: event.target.checked, days: alerts.banner.days },
                      }),
                    event.target.checked ? "The banner is on." : "The banner is off.",
                  )
                }
              />
              Show the banner for what has expired or ends within
            </label>
            <select
              aria-label="Days ahead"
              className="h-8 rounded-md border border-field bg-surface px-2 text-sm text-fg"
              value={alerts.banner.days}
              disabled={!canEdit || busy !== null || !alerts.banner.on}
              onChange={(event) =>
                void run(
                  "banner",
                  () => setRenewalBanner({ data: { on: true, days: Number(event.target.value) } }),
                  "Saved.",
                )
              }
            >
              {BANNER_DAY_CHOICES.map((days) => (
                <option key={days} value={days}>
                  {days} days
                </option>
              ))}
            </select>
          </div>
        </div>
      </Panel>
      <Panel title="Teams or Slack alerts">
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5 text-sm text-muted">
            <p>A message in a channel 90, 30 and 7 days before something ends, and when it does.</p>
            <ul className="list-disc space-y-0.5 pl-5 text-xs">
              <li>Each step is posted once; a new end date starts over.</li>
              <li>Checked every hour; messages wait until 08:00 (server time).</li>
            </ul>
          </div>
          {!alerts.on ? (
            <LockedNote feature={FEATURES.alerts}>
              {alerts.configured
                ? "Alerts are paused because the license doesn't include Teams and Slack alerts. The saved address is kept."
                : "Teams and Slack alerts are part of Pro and Enterprise."}
            </LockedNote>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            {alerts.configured && !alerts.on ? (
              <Status kind="off">Paused</Status>
            ) : alerts.configured ? (
              <Status kind="up">Sending to {KIND_NAME[alerts.kind ?? "other"]}</Status>
            ) : (
              <Status kind="off">Not set up</Status>
            )}
            {alerts.host ? (
              <span className="font-mono text-xs text-muted">{alerts.host}</span>
            ) : null}
            {alerts.lastSent ? (
              <span className="text-xs text-muted">
                Last alert {formatDateTime(alerts.lastSent)}
              </span>
            ) : null}
          </div>
          {alerts.lastError ? (
            <p className="rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down">
              Last try failed: {alerts.lastError}
            </p>
          ) : null}
          {canEdit && !alerts.on ? (
            alerts.configured ? (
              <div>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy !== null}
                  onClick={() =>
                    void run(
                      "off",
                      () => setRenewalWebhook({ data: { url: null } }),
                      "Alerts turned off.",
                    )
                  }
                >
                  <BellOff aria-hidden="true" />
                  Turn off and forget the address
                </Button>
              </div>
            ) : null
          ) : canEdit ? (
            <form onSubmit={save} className="flex flex-col gap-3">
              <Field
                label={alerts.configured ? "Replace the webhook address" : "Webhook address"}
                hint="The address is stored encrypted and is never shown again, because anyone who has it can post to the channel."
              >
                <Input
                  type="password"
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                  placeholder="https://…"
                  autoComplete="off"
                  className="font-mono"
                />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="submit"
                  disabled={!url.trim() || busy !== null}
                  whyDisabled={busy === null && "Paste the address first."}
                >
                  {busy === "save" ? "Saving…" : "Save"}
                </Button>
                {alerts.configured ? (
                  <>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={busy !== null}
                      onClick={() =>
                        void run(
                          "test",
                          () => testRenewalWebhook(),
                          "Test message sent. Check the channel.",
                        )
                      }
                    >
                      <Send aria-hidden="true" />
                      {busy === "test" ? "Sending…" : "Send test message"}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={busy !== null}
                      onClick={() =>
                        void run(
                          "off",
                          () => setRenewalWebhook({ data: { url: null } }),
                          "Alerts turned off.",
                        )
                      }
                    >
                      <BellOff aria-hidden="true" />
                      Turn off
                    </Button>
                  </>
                ) : null}
              </div>
            </form>
          ) : (
            <p className="text-sm text-muted">Only admins can change where alerts go.</p>
          )}
          {message ? (
            <p
              role="status"
              className={
                message.ok
                  ? "text-sm text-up"
                  : "rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down"
              }
            >
              {message.text}
            </p>
          ) : null}
        </div>
      </Panel>
      <Panel title="Getting the address">
        <div className="flex flex-col gap-3 text-sm text-fg">
          <div>
            <p className="font-medium">Microsoft Teams</p>
            <p className="text-muted">
              In the channel, open <span className="text-fg">⋯ → Workflows</span> and pick{" "}
              <span className="text-fg">“Send webhook alerts to a channel”</span>. Finish it and
              copy the address it shows.
            </p>
          </div>
          <div>
            <p className="font-medium">Slack</p>
            <p className="text-muted">
              Add the <span className="text-fg">Incoming Webhooks</span> app to your workspace,
              choose the channel, and copy the Webhook URL.
            </p>
          </div>
          <p className="text-xs text-muted">
            The server running PortBee needs to reach the internet (or your proxy) for this to work.
          </p>
        </div>
      </Panel>
    </div>
  );
}
