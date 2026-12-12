import { Archive, ScrollText, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Panel } from "@/components/ui/panel";
import { getRetention, previewRetention, saveRetention } from "@/lib/retention/functions";
import {
  RETENTION_CHOICES,
  retentionLabel,
  type RetentionCounts,
  type RetentionPeriods,
  type RetentionSettings,
} from "@/lib/retention/types";
import type { StorageMode } from "@/lib/storage/types";
import { formatDateTime } from "@/lib/dates";
import { friendlyError } from "@/lib/errors";

const selectClass =
  "h-9 w-full min-w-0 rounded-md border border-field bg-surface px-2 text-sm text-fg sm:w-48";

function plural(count: number, one: string, many: string) {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

function removedText(counts: RetentionCounts): string {
  const parts = [
    counts.backups
      ? `${plural(counts.backups, "config backup copy", "config backup copies")} here`
      : "",
    counts.audit ? `${plural(counts.audit, "audit log entry", "audit log entries")} here` : "",
    counts.storageBackups
      ? `${plural(counts.storageBackups, "config backup copy", "config backup copies")} on storage`
      : "",
    counts.storageAudit
      ? `${plural(counts.storageAudit, "audit log entry", "audit log entries")} on storage`
      : "",
  ].filter(Boolean);
  return parts.join(", ");
}

const PERIOD_KEYS = ["backupDays", "auditDays", "storageBackupDays", "storageAuditDays"] as const;
const periodsOf = (settings: RetentionPeriods): RetentionPeriods => ({
  backupDays: settings.backupDays,
  auditDays: settings.auditDays,
  storageBackupDays: settings.storageBackupDays,
  storageAuditDays: settings.storageAuditDays,
});

/**
 * How long config backup copies and audit log entries are kept, on this server and (when they
 * are kept there) on storage. Free in every edition.
 */
export function RetentionPanel({ modes }: { modes: { backups: StorageMode; audit: StorageMode } }) {
  const [saved, setSaved] = useState<RetentionSettings | null>(null);
  const [periods, setPeriods] = useState<RetentionPeriods | null>(null);
  const [preview, setPreview] = useState<RetentionCounts | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void getRetention()
      .then((settings) => {
        setSaved(settings);
        setPeriods(periodsOf(settings));
      })
      .catch((err: unknown) => setError(friendlyError(err, "Could not read the settings.")));
  }, []);

  const changed = Boolean(
    saved && periods && PERIOD_KEYS.some((key) => saved[key] !== periods[key]),
  );

  // What saving would delete right now, so a shorter period never surprises anyone.
  useEffect(() => {
    if (!changed || !periods) {
      setPreview(null);
      return;
    }
    let live = true;
    void previewRetention({ data: periods })
      .then((counts) => live && setPreview(counts))
      .catch(() => live && setPreview(null));
    return () => {
      live = false;
    };
  }, [changed, periods]);

  async function save() {
    if (!periods) return;
    setBusy(true);
    setError(null);
    try {
      const result = await saveRetention({ data: periods });
      setSaved(result.settings);
      setNotice(
        removedText(result.removed)
          ? `Saved. Deleted ${removedText(result.removed)}.`
          : "Saved. Nothing was old enough to delete.",
      );
    } catch (err) {
      setError(friendlyError(err, "Could not save how long data is kept. Try again."));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  if (!saved || !periods) {
    return error ? (
      <p className="text-sm text-down">{error}</p>
    ) : (
      <p className="text-sm text-muted">Loading…</p>
    );
  }

  const set = (key: keyof RetentionPeriods) => (days: number | null) =>
    setPeriods({ ...periods, [key]: days });
  const deletes = preview ? removedText(preview) : "";
  const waiting = "Remote: what is here is waiting to be sent, and is never removed by age.";
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <Panel title="How long things are kept">
        <div className="flex flex-col divide-y divide-border">
          <Row
            icon={<Archive className="size-4 text-accent" aria-hidden="true" />}
            title="Config Backups"
            help="Versions older than this are deleted. The newest version of each device is always kept, however old, and the limit of versions per device in Config Backups still applies."
            places={[
              modes.backups === "remote"
                ? { label: "On this server", note: waiting }
                : {
                    label: "On this server",
                    value: periods.backupDays,
                    onChange: set("backupDays"),
                    aria: "Keep config backup copies on this server for",
                  },
              ...(modes.backups !== "local"
                ? [
                    {
                      label: "On storage",
                      value: periods.storageBackupDays,
                      onChange: set("storageBackupDays"),
                      aria: "Keep config backup copies on storage for",
                    },
                  ]
                : []),
            ]}
          />
          <Row
            icon={<ScrollText className="size-4 text-accent" aria-hidden="true" />}
            title="Audit log"
            help="Entries older than this are deleted, including ones in older log files. Each clean-up that deletes something is itself written to the audit log."
            places={[
              modes.audit === "remote"
                ? { label: "On this server", note: waiting }
                : {
                    label: "On this server",
                    value: periods.auditDays,
                    onChange: set("auditDays"),
                    aria: "Keep audit log entries on this server for",
                  },
              ...(modes.audit !== "local"
                ? [
                    {
                      label: "On storage",
                      value: periods.storageAuditDays,
                      onChange: set("storageAuditDays"),
                      aria: "Keep audit log entries on storage for",
                    },
                  ]
                : []),
            ]}
          />
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <p className="text-xs text-muted" aria-live="polite">
            {changed
              ? deletes
                ? `Saving deletes ${deletes} now.`
                : preview
                  ? "Saving deletes nothing now."
                  : "Checking what this would delete…"
              : "Old ones are removed every 6 hours, and right after you save."}
          </p>
          <div className="flex gap-2">
            {changed ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => setPeriods(periodsOf(saved))}
              >
                Undo
              </Button>
            ) : null}
            <Button
              type="button"
              disabled={!changed || busy || !preview}
              onClick={() => (deletes ? setConfirming(true) : void save())}
            >
              {busy ? "Saving…" : "Save"}
            </Button>
          </div>
        </div>
        {notice ? (
          <p className="mt-3 rounded-md bg-up/10 px-3 py-2 text-sm text-up">{notice}</p>
        ) : null}
        {error ? (
          <p className="mt-3 rounded-md bg-down/10 px-3 py-2 text-sm text-down">{error}</p>
        ) : null}
      </Panel>
      <p className="text-xs text-muted">
        {saved.lastRun
          ? `Last clean-up ${formatDateTime(saved.lastRun.at)}: ${removedText(saved.lastRun) || "nothing was old enough to delete"}.`
          : "Everything is kept forever until you choose a period here."}
      </p>

      {confirming ? (
        <Modal label="Delete old data now?" onClose={() => setConfirming(false)}>
          <Panel
            title={
              <span className="flex items-center gap-2 text-base">
                <Trash2 className="size-5 shrink-0 text-down" aria-hidden="true" />
                Delete old data now?
              </span>
            }
            className="border-down shadow-2xl"
          >
            <ul className="space-y-1 text-sm text-fg">
              <li>
                Config Backups:{" "}
                <span className="font-semibold">
                  {retentionLabel(periods.backupDays).toLowerCase()}
                </span>{" "}
                here
                {modes.backups !== "local" ? (
                  <>
                    ,{" "}
                    <span className="font-semibold">
                      {retentionLabel(periods.storageBackupDays).toLowerCase()}
                    </span>{" "}
                    on storage
                  </>
                ) : null}
              </li>
              <li>
                Audit log:{" "}
                <span className="font-semibold">
                  {retentionLabel(periods.auditDays).toLowerCase()}
                </span>{" "}
                here
                {modes.audit !== "local" ? (
                  <>
                    ,{" "}
                    <span className="font-semibold">
                      {retentionLabel(periods.storageAuditDays).toLowerCase()}
                    </span>{" "}
                    on storage
                  </>
                ) : null}
              </li>
            </ul>
            <p className="mt-3 text-sm font-medium text-fg">
              This deletes {deletes} right away. They can't be brought back.
            </p>
            <div className="mt-4 flex flex-wrap justify-end gap-2 border-t border-border pt-4">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setConfirming(false)}
                autoFocus
              >
                Keep
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={busy}
                onClick={() => void save()}
              >
                <Trash2 aria-hidden="true" />
                {busy ? "Deleting…" : "Save and delete"}
              </Button>
            </div>
          </Panel>
        </Modal>
      ) : null}
    </div>
  );
}

type Place =
  | { label: string; note: string }
  | { label: string; value: number | null; onChange: (days: number | null) => void; aria: string };

function Row({
  icon,
  title,
  help,
  places,
}: {
  icon: React.ReactNode;
  title: string;
  help: string;
  places: Place[];
}) {
  return (
    <div className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <p className="flex items-center gap-2 text-sm font-semibold text-fg">
          {icon}
          {title}
        </p>
        <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted">{help}</p>
      </div>
      <div className="flex flex-col gap-2">
        {places.map((place) => (
          <div
            key={place.label}
            className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between"
          >
            <span className="text-sm text-fg">{place.label}</span>
            {"note" in place ? (
              <span className="max-w-sm text-xs text-muted sm:text-right">{place.note}</span>
            ) : (
              <PeriodSelect value={place.value} onChange={place.onChange} label={place.aria} />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function PeriodSelect({
  value,
  onChange,
  label,
}: {
  value: number | null;
  onChange: (days: number | null) => void;
  label: string;
}) {
  // A period set some other way (by hand in the file) still shows, as "N days".
  const choices = RETENTION_CHOICES.some((choice) => choice.days === value)
    ? RETENTION_CHOICES
    : [...RETENTION_CHOICES, { days: value, label: `${value} days` }];
  return (
    <select
      aria-label={label}
      className={selectClass}
      value={value === null ? "forever" : String(value)}
      onChange={(event) =>
        onChange(event.target.value === "forever" ? null : Number(event.target.value))
      }
    >
      {choices.map((choice) => (
        <option key={choice.label} value={choice.days === null ? "forever" : String(choice.days)}>
          {choice.label}
        </option>
      ))}
    </select>
  );
}
