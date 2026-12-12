import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/panel";
import { Segmented } from "@/components/ui/segmented";
import { Status } from "@/components/ui/status";
import { tableHead, tableWrap, td, th, tr } from "@/components/ui/table";
import { formatDateTime } from "@/lib/dates";
import { friendlyError } from "@/lib/errors";
import {
  CRITICAL_MAX_FAILURES,
  CRITICAL_MAX_MINUTES,
  CRITICAL_MIN_MINUTES,
  describeCriticalCheck,
  type CriticalCheck,
  type CriticalDevice,
  type CriticalInfo,
} from "@/lib/ipam/critical";
import { saveIpamCriticalCheck } from "@/lib/ipam/functions";
import { timeAgo } from "@/lib/ipam/time";
import { useCan } from "@/lib/users/me";
import { cn } from "@/lib/utils";

const KIND_NAME = { teams: "Microsoft Teams", slack: "Slack", other: "a webhook" } as const;

function DeviceStatus({ device }: { device: CriticalDevice }) {
  if (device.status === "down")
    return (
      <Status kind="down">
        Down{device.downSince ? ` since ${formatDateTime(device.downSince)}` : ""}
      </Status>
    );
  if (device.status === "failing")
    return (
      <Status kind="idle">
        {device.failures} failed check{device.failures === 1 ? "" : "s"}
      </Status>
    );
  if (device.status === "up") return <Status kind="up">Up</Status>;
  return <Status kind="off">Not checked yet</Status>;
}

/**
 * IPAM → Advanced settings → Critical devices: one setting for how every address ticked Critical
 * is checked, the list of them with their state, and where their alerts go.
 */
export function CriticalSettings({
  info,
  onInfo,
  onOpen,
}: {
  info: CriticalInfo;
  onInfo: (next: CriticalInfo) => void;
  onOpen: (netId: string, ip: string) => void;
}) {
  const canEdit = useCan("ipam", "manage");
  const [draft, setDraft] = useState<CriticalCheck>(info.check);
  const [minutes, setMinutes] = useState(String(info.check.everyMinutes));
  const [failures, setFailures] = useState(String(info.check.failures));
  const [port, setPort] = useState(String(info.check.port));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  function take(next: CriticalInfo) {
    onInfo(next);
    setDraft(next.check);
    setMinutes(String(next.check.everyMinutes));
    setFailures(String(next.check.failures));
    setPort(String(next.check.port));
  }

  const devices = info.devices;

  const minutesN = Number(minutes);
  const failuresN = Number(failures);
  const portN = Number(port);
  const valid =
    Number.isInteger(minutesN) &&
    minutesN >= CRITICAL_MIN_MINUTES &&
    minutesN <= CRITICAL_MAX_MINUTES &&
    Number.isInteger(failuresN) &&
    failuresN >= 1 &&
    failuresN <= CRITICAL_MAX_FAILURES &&
    (draft.method !== "tcp" || (Number.isInteger(portN) && portN >= 1 && portN <= 65535));
  const next: CriticalCheck | null = valid
    ? {
        method: draft.method,
        port: draft.method === "tcp" ? portN : draft.port,
        everyMinutes: minutesN,
        failures: failuresN,
      }
    : null;
  const changed =
    next !== null &&
    (next.method !== info.check.method ||
      next.port !== info.check.port ||
      next.everyMinutes !== info.check.everyMinutes ||
      next.failures !== info.check.failures);

  async function save() {
    if (!next) return;
    setBusy(true);
    setNote(null);
    try {
      take(await saveIpamCriticalCheck({ data: next }));
      setNote({ ok: true, text: `Saved: ${describeCriticalCheck(next)}.` });
    } catch (err) {
      setNote({
        ok: false,
        text: friendlyError(err, "Could not save the critical device checks."),
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <p className="text-[13px] font-medium text-fg">Critical devices</p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted">
          Tick Critical on an address (in a network's address list, or its details) to have it
          checked on its own. When it goes down, an alert goes to Teams or Slack, with a reminder
          every 24 hours while it stays down and another when it is back up. Untick Critical to stop
          its checks and alerts. These settings apply to every critical device.
        </p>
      </div>

      {!info.webhook.configured ? (
        <p className="rounded-md border border-border bg-raised/60 px-3 py-2 text-sm text-muted">
          No alerts are sent yet: save a Teams or Slack webhook in Certs & Licenses → Alerts.
          Devices are still checked and their state shows below.
        </p>
      ) : !info.webhook.on ? (
        <p className="rounded-md border border-border bg-raised/60 px-3 py-2 text-sm text-muted">
          Alerts are paused because the license doesn't include Teams and Slack alerts.
        </p>
      ) : (
        <p className="text-xs text-muted">
          Alerts go to {KIND_NAME[info.webhook.kind ?? "other"]}, the webhook saved in Certs &
          Licenses → Alerts.
        </p>
      )}

      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <Segmented
          name="critical-method"
          label="Check with"
          value={draft.method}
          options={[
            { id: "icmp", label: "Ping (ICMP)" },
            { id: "tcp", label: "TCP port" },
          ]}
          onChange={(method) => canEdit && !busy && setDraft({ ...draft, method })}
        />
        {draft.method === "tcp" ? (
          <Field label="Port" className="w-24">
            <Input
              inputMode="numeric"
              value={port}
              disabled={!canEdit || busy}
              onChange={(event) => setPort(event.target.value.replace(/\D/g, "").slice(0, 5))}
              aria-label="TCP port"
            />
          </Field>
        ) : null}
        <Field label="Check every (minutes)" className="w-40">
          <Input
            inputMode="numeric"
            value={minutes}
            disabled={!canEdit || busy}
            onChange={(event) => setMinutes(event.target.value.replace(/\D/g, "").slice(0, 4))}
          />
        </Field>
        <Field label="Down after (failed checks in a row)" className="w-60">
          <Input
            inputMode="numeric"
            value={failures}
            disabled={!canEdit || busy}
            onChange={(event) => setFailures(event.target.value.replace(/\D/g, "").slice(0, 2))}
          />
        </Field>
      </div>
      <p className="-mt-2 text-xs text-muted">
        {draft.method === "tcp"
          ? "Up means the port accepts a connection. A refused connection counts as a failed check."
          : "Up means the device answers ping."}{" "}
        At least every {CRITICAL_MIN_MINUTES} minute; down after 1 to {CRITICAL_MAX_FAILURES} failed
        checks.
      </p>

      {canEdit ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={busy || !changed}
            whyDisabled={
              !busy &&
              !valid &&
              `Check every 1 to ${CRITICAL_MAX_MINUTES} minutes, down after 1 to ${CRITICAL_MAX_FAILURES} failed checks${draft.method === "tcp" ? ", on a port from 1 to 65535" : ""}.`
            }
            onClick={() => void save()}
          >
            {busy ? "Saving…" : "Save"}
          </Button>
          {note ? (
            <span className={cn("text-xs", note.ok ? "text-up" : "text-down")}>{note.text}</span>
          ) : null}
        </div>
      ) : (
        <p className="text-xs text-muted">An IPAM admin can change these.</p>
      )}

      {devices.length === 0 ? (
        <p className="text-sm text-muted">
          No critical devices yet. Select an address in a network and tick Critical.
        </p>
      ) : (
        <div className={tableWrap}>
          <table className="w-full text-left text-sm">
            <thead className={tableHead}>
              <tr>
                <th className={th}>Address</th>
                <th className={th}>Network</th>
                <th className={th}>State</th>
                <th className={th}>Last checked</th>
              </tr>
            </thead>
            <tbody>
              {devices.map((device) => (
                <tr key={device.ip} className={tr}>
                  <td className={td}>
                    <button
                      type="button"
                      className="font-mono text-fg hover:text-accent hover:underline"
                      onClick={() => onOpen(device.netId, device.ip)}
                    >
                      {device.ip}
                    </button>
                    {device.label ? (
                      <span className="block text-xs text-muted">{device.label}</span>
                    ) : null}
                  </td>
                  <td className={cn(td, "text-muted")}>
                    <span className="font-mono text-[13px]">{device.cidr}</span>
                    {device.netName ? (
                      <span className="block text-xs">{device.netName}</span>
                    ) : null}
                  </td>
                  <td className={td}>
                    <DeviceStatus device={device} />
                  </td>
                  <td
                    className={cn(td, "whitespace-nowrap text-muted")}
                    title={device.lastCheckAt ? formatDateTime(device.lastCheckAt) : undefined}
                  >
                    {device.lastCheckAt ? timeAgo(device.lastCheckAt) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
