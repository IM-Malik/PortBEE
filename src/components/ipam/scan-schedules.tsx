import { CalendarClock, Pencil, Play, Plus, Search, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { selectClass } from "@/components/ipam/styles";
import { canScan, parseCidr } from "@/lib/ipam/cidr";
import {
  deleteScanSchedule,
  getScanSchedules,
  runScanScheduleNow,
  saveScanSchedule,
  setScanScheduleEnabled,
} from "@/lib/ipam/functions";
import { describeEvery, nextScanSlot, WEEKDAYS } from "@/lib/ipam/schedule-time";
import { ipOrder } from "@/lib/ipam/stats";
import {
  SCAN_HOURS,
  type IpamNet,
  type ScanEvery,
  type ScanRunResult,
  type ScanSchedule,
} from "@/lib/ipam/types";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";
import { formatDateTime } from "@/lib/dates";

const messageOf = (err: unknown, fallback: string) => friendlyError(err, fallback);

function when(iso: string) {
  return formatDateTime(iso, iso);
}

function plural(count: number, one: string, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

/** "Scanned 4 subnets, 37 up · 1 failed" */
function resultText(run: ScanRunResult): string {
  const parts = [`${plural(run.scanned, "subnet")} scanned, ${run.up} up`];
  if (run.failed.length) parts.push(`${run.failed.length} failed`);
  if (run.missing) parts.push(`${plural(run.missing, "subnet")} deleted since`);
  return parts.join(" · ");
}

/** Subnets a schedule can scan: no smaller subnets under them, and small enough to ping. */
function scannableNets(nets: IpamNet[]): IpamNet[] {
  return nets
    .filter((net) => {
      if (nets.some((row) => row.parentId === net.id)) return false;
      const cidr = parseCidr(net.cidr);
      return !("error" in cidr) && canScan(cidr);
    })
    .sort(
      (a, b) =>
        ipOrder(a.cidr.split("/")[0]) - ipOrder(b.cidr.split("/")[0]) ||
        a.cidr.localeCompare(b.cidr),
    );
}

/**
 * IPAM → Scheduled scans: named sets of subnets that are scanned on their own, every few hours, daily
 * or weekly. Everyone sees them; admins make, change, switch and run them.
 */
export function ScanSchedules({
  nets,
  lockedIds,
  canEdit,
  canUse = canEdit,
  onScanned,
  onChanged,
  onClose,
  className,
}: {
  nets: IpamNet[];
  lockedIds: Set<string>;
  canEdit: boolean;
  /** May run a schedule now (IPAM at Use). */
  canUse?: boolean;
  /** A run finished: reload the networks so the new results show. */
  onScanned: () => void;
  /** The list changed (for the count on the button that opens it). */
  onChanged?: (schedules: ScanSchedule[]) => void;
  /** Shown in a drawer: its close button. */
  onClose?: () => void;
  className?: string;
}) {
  const [schedules, setSchedules] = useState<ScanSchedule[] | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [form, setForm] = useState<{ editing: ScanSchedule | null } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const view = await getScanSchedules();
      setSchedules(view.schedules);
      onChanged?.(view.schedules);
      setRunning(view.running);
    } catch (err) {
      setError(messageOf(err, "Could not load the scan schedules."));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onChanged is a notification only
  }, []);

  useEffect(() => {
    void load();
    // A scheduled run can finish while the page is open: look again every minute.
    const timer = setInterval(() => void load(), 60_000);
    return () => clearInterval(timer);
  }, [load]);

  const byId = useMemo(() => new Map(nets.map((net) => [net.id, net])), [nets]);

  async function act(id: string, fn: () => Promise<unknown>, done: string) {
    setBusy(id);
    setError(null);
    try {
      await fn();
      setNotice(done);
      await load();
    } catch (err) {
      setError(messageOf(err, "That did not work."));
    } finally {
      setBusy(null);
    }
  }

  async function runNow(schedule: ScanSchedule) {
    setBusy(schedule.id);
    setRunning(schedule.id);
    setError(null);
    setNotice(null);
    try {
      const result = await runScanScheduleNow({ data: { id: schedule.id } });
      setNotice(`"${schedule.name}": ${resultText(result)}.`);
      onScanned();
    } catch (err) {
      setError(messageOf(err, "The scan did not run."));
    } finally {
      setBusy(null);
      await load();
    }
  }

  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <CalendarClock className="size-4 text-accent" aria-hidden="true" />
          Scheduled scans
          {schedules?.length ? (
            <span className="text-xs font-normal text-muted">{schedules.length}</span>
          ) : null}
        </span>
      }
      bodyClassName="p-0"
      className={className}
      actions={
        <>
          {canEdit && !form ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setForm({ editing: null })}
              disabled={nets.length === 0}
            >
              <Plus aria-hidden="true" />
              New schedule
            </Button>
          ) : null}
          {onClose ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="w-8 px-0"
              onClick={onClose}
              aria-label="Close scheduled scans"
              title="Close"
            >
              <X aria-hidden="true" />
            </Button>
          ) : null}
        </>
      }
    >
      {error ? (
        <p className="border-b border-border bg-down/10 px-4 py-2 text-sm text-down">{error}</p>
      ) : null}
      {notice ? (
        <div className="flex items-center gap-2 border-b border-border bg-up/10 px-4 py-2 text-sm text-up">
          <span className="flex-1">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss"
            className="rounded p-1 hover:bg-up/10"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {form ? (
        <ScheduleForm
          key={form.editing?.id ?? "new"}
          editing={form.editing}
          nets={nets}
          lockedIds={lockedIds}
          onCancel={() => setForm(null)}
          onSaved={async (saved, isNew) => {
            setForm(null);
            setNotice(
              isNew
                ? `"${saved.name}" is saved${saved.enabled ? `. First run ${when(nextScanSlot(saved.every, new Date()).toISOString())}` : ", switched off"}.`
                : `"${saved.name}" is saved.`,
            );
            await load();
          }}
        />
      ) : null}

      {schedules === null ? (
        <p className="px-4 py-4 text-sm text-muted">Loading…</p>
      ) : schedules.length === 0 ? (
        form ? null : (
          <Empty title="No scheduled scans yet">
            {canEdit
              ? "Choose subnets to scan on their own: every few hours, every day or every week. New schedule starts one."
              : "An admin can set subnets to be scanned on their own here."}
          </Empty>
        )
      ) : (
        <ul className="divide-y divide-border">
          {schedules.map((schedule) => {
            const chosen = schedule.subnetIds
              .map((id) => byId.get(id))
              .filter((net): net is IpamNet => Boolean(net));
            const locked = chosen.filter((net) => lockedIds.has(net.id)).length;
            const isRunning = running === schedule.id;
            return (
              <li key={schedule.id} className="flex flex-col gap-2 px-4 py-3">
                <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-semibold text-fg">{schedule.name}</span>
                      <Badge>{describeEvery(schedule.every)}</Badge>
                      {isRunning ? <Badge variant="accent">Scanning now…</Badge> : null}
                    </p>
                    <p
                      className="mt-1 text-xs text-muted"
                      title={chosen.map((net) => net.cidr).join(", ")}
                    >
                      {plural(chosen.length, "subnet")}:{" "}
                      <span className="font-mono">
                        {chosen
                          .slice(0, 4)
                          .map((net) => net.cidr)
                          .join(", ")}
                      </span>
                      {chosen.length > 4 ? ` and ${chosen.length - 4} more` : ""}
                      {locked ? (
                        <span className="text-down">
                          {" "}
                          · {locked} over the license limit, not scanned
                        </span>
                      ) : null}
                    </p>
                  </div>
                  <label
                    className={cn(
                      "flex items-center gap-2 text-sm",
                      canEdit ? "cursor-pointer" : "cursor-default",
                    )}
                  >
                    <span className={schedule.enabled ? "font-medium text-up" : "text-muted"}>
                      {schedule.enabled ? "On" : "Off"}
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={schedule.enabled}
                      aria-label={`Schedule ${schedule.name}`}
                      disabled={!canEdit || busy === schedule.id}
                      onClick={() =>
                        void act(
                          schedule.id,
                          () =>
                            setScanScheduleEnabled({
                              data: { id: schedule.id, enabled: !schedule.enabled },
                            }),
                          `"${schedule.name}" is ${schedule.enabled ? "off" : "on"}.`,
                        )
                      }
                      className={cn(
                        "relative h-5 w-9 rounded-full transition-colors disabled:opacity-50",
                        schedule.enabled ? "bg-up-led" : "bg-border-strong",
                      )}
                    >
                      <span
                        className={cn(
                          "absolute top-0.5 size-4 rounded-full bg-white shadow transition-[left]",
                          schedule.enabled ? "left-[1.125rem]" : "left-0.5",
                        )}
                      />
                    </button>
                  </label>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
                  <span>
                    {schedule.enabled
                      ? `Next run ${when(nextScanSlot(schedule.every, new Date()).toISOString())}`
                      : "Switched off"}
                  </span>
                  <span className={schedule.lastRun?.failed.length ? "text-down" : undefined}>
                    {schedule.lastRun
                      ? `Last run ${when(schedule.lastRun.at)}${schedule.lastRun.how === "manual" ? " (run now)" : ""}: ${resultText(schedule.lastRun)}`
                      : "Not run yet"}
                  </span>
                  {canEdit || canUse ? (
                    <span className="ml-auto flex gap-1">
                      {deleting === schedule.id ? (
                        <>
                          <span className="self-center text-xs text-fg">
                            Delete "{schedule.name}"?
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={busy === schedule.id}
                            onClick={() =>
                              void act(
                                schedule.id,
                                () => deleteScanSchedule({ data: { id: schedule.id } }),
                                `"${schedule.name}" is deleted.`,
                              )
                            }
                          >
                            <Trash2 aria-hidden="true" />
                            Delete
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setDeleting(null)}
                          >
                            Keep
                          </Button>
                        </>
                      ) : (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={Boolean(busy) || Boolean(running)}
                            onClick={() => void runNow(schedule)}
                          >
                            <Play aria-hidden="true" />
                            {isRunning ? "Scanning…" : "Run now"}
                          </Button>
                          {canEdit ? (
                            <>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="w-8 px-0"
                                aria-label={`Edit ${schedule.name}`}
                                title="Edit"
                                onClick={() => setForm({ editing: schedule })}
                              >
                                <Pencil aria-hidden="true" />
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="w-8 px-0"
                                aria-label={`Delete ${schedule.name}`}
                                title="Delete"
                                onClick={() => setDeleting(schedule.id)}
                              >
                                <Trash2 aria-hidden="true" />
                              </Button>
                            </>
                          ) : null}
                        </>
                      )}
                    </span>
                  ) : null}
                </div>
                {schedule.lastRun?.failed.length ? (
                  <ul className="space-y-0.5 rounded-md bg-down/10 px-3 py-2 font-mono text-xs text-down">
                    {schedule.lastRun.failed.slice(0, 5).map((row) => (
                      <li key={row.cidr}>
                        {row.cidr}: {row.error}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <p className="border-t border-border px-4 py-2.5 text-xs leading-relaxed text-muted">
        Times are the server's. A run missed while the server was off happens once when it is back.
        MAC addresses from switches use the backup account saved in Config Backups, when there is
        one.
      </p>
    </Panel>
  );
}

type Often = "1" | "2" | "3" | "4" | "6" | "8" | "12" | "daily" | "weekly";

function ScheduleForm({
  editing,
  nets,
  lockedIds,
  onCancel,
  onSaved,
}: {
  editing: ScanSchedule | null;
  nets: IpamNet[];
  lockedIds: Set<string>;
  onCancel: () => void;
  onSaved: (saved: ScanSchedule, isNew: boolean) => void | Promise<void>;
}) {
  const every = editing?.every;
  const [name, setName] = useState(editing?.name ?? "");
  const [often, setOften] = useState<Often>(
    every ? (every.kind === "hours" ? (String(every.hours) as Often) : every.kind) : "daily",
  );
  const [minute, setMinute] = useState(every?.kind === "hours" ? every.minute : 0);
  const [time, setTime] = useState(every && every.kind !== "hours" ? every.time : "02:00");
  const [weekday, setWeekday] = useState(every?.kind === "weekly" ? every.weekday : 1);
  const [enabled, setEnabled] = useState(editing?.enabled ?? true);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(editing?.subnetIds ?? []));
  const [filter, setFilter] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const options = useMemo(() => scannableNets(nets), [nets]);
  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return options;
    return options.filter((net) =>
      `${net.cidr} ${net.name} ${net.vlan ? `vlan ${net.vlan}` : ""}`
        .toLowerCase()
        .includes(needle),
    );
  }, [options, filter]);
  const parentOf = useMemo(() => new Map(nets.map((net) => [net.id, net])), [nets]);
  const allShown = shown.length > 0 && shown.every((net) => picked.has(net.id));

  function toggle(id: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function everyValue(): ScanEvery {
    if (often === "daily") return { kind: "daily", time };
    if (often === "weekly") return { kind: "weekly", weekday, time };
    return { kind: "hours", hours: Number(often) as (typeof SCAN_HOURS)[number], minute };
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      // Only subnets that still exist and can be scanned are sent.
      const ids = options.filter((net) => picked.has(net.id)).map((net) => net.id);
      const saved = await saveScanSchedule({
        data: { id: editing?.id, name, subnetIds: ids, every: everyValue(), enabled },
      });
      await onSaved(saved, !editing);
    } catch (err) {
      setError(messageOf(err, "Could not save the schedule."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-4 border-b border-border bg-raised/50 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="text-sm font-semibold text-fg">
        {editing ? `Edit "${editing.name}"` : "New scan schedule"}
      </p>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Field label="Name" className="col-span-2">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Core subnets"
            maxLength={60}
            autoFocus
          />
        </Field>
        <Field label="How often" className="col-span-2 md:col-span-1">
          <select
            value={often}
            onChange={(event) => setOften(event.target.value as Often)}
            className={selectClass}
          >
            {SCAN_HOURS.map((hours) => (
              <option key={hours} value={String(hours)}>
                {hours === 1 ? "Every hour" : `Every ${hours} hours`}
              </option>
            ))}
            <option value="daily">Every day</option>
            <option value="weekly">Every week</option>
          </select>
        </Field>
        {often === "daily" || often === "weekly" ? (
          <>
            {often === "weekly" ? (
              <Field label="On">
                <select
                  value={weekday}
                  onChange={(event) => setWeekday(Number(event.target.value))}
                  className={selectClass}
                >
                  {WEEKDAYS.map((day, index) => (
                    <option key={day} value={index}>
                      {day}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}
            <Field label="At">
              <Input
                type="time"
                value={time}
                onChange={(event) => setTime(event.target.value)}
                required
              />
            </Field>
          </>
        ) : (
          <Field label="Minutes past the hour">
            <Input
              type="number"
              min={0}
              max={59}
              value={minute}
              onChange={(event) =>
                setMinute(Math.max(0, Math.min(59, Number(event.target.value) || 0)))
              }
            />
          </Field>
        )}
      </div>

      <div>
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-medium text-fg">
            Networks to scan <span className="font-normal text-muted">· {picked.size} chosen</span>
          </p>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-faint"
                aria-hidden="true"
              />
              <Input
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder="Search by network, name or VLAN"
                aria-label="Filter subnets"
                className="h-8 w-60 pl-7 text-xs"
              />
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={shown.length === 0}
              onClick={() =>
                setPicked((prev) => {
                  const next = new Set(prev);
                  for (const net of shown) {
                    if (allShown) next.delete(net.id);
                    else next.add(net.id);
                  }
                  return next;
                })
              }
            >
              {allShown ? "Clear these" : filter ? "Choose these" : "Choose all"}
            </Button>
          </div>
        </div>
        <div className="max-h-72 overflow-auto rounded-md border border-border bg-surface">
          {shown.length === 0 ? (
            <p className="px-3 py-3 text-xs text-muted">
              {options.length === 0
                ? "No subnet can be scanned: add subnets small enough to ping (up to /20, 4,096 addresses)."
                : "No subnet matches."}
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {shown.map((net) => {
                const parent = net.parentId ? parentOf.get(net.parentId) : null;
                const locked = lockedIds.has(net.id);
                return (
                  <li key={net.id}>
                    <label className="flex cursor-pointer items-center gap-3 px-3 py-1.5 text-sm hover:bg-raised">
                      <input
                        type="checkbox"
                        checked={picked.has(net.id)}
                        onChange={() => toggle(net.id)}
                        className="size-4 accent-[var(--color-accent)]"
                      />
                      <span className="w-36 shrink-0 font-mono text-xs font-semibold text-fg">
                        {net.cidr}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-fg">
                        {net.name || <span className="text-faint">No name</span>}
                      </span>
                      {net.vlan ? (
                        <span className="shrink-0 text-xs text-muted">VLAN {net.vlan}</span>
                      ) : null}
                      {parent ? (
                        <span className="hidden shrink-0 font-mono text-[11px] text-faint sm:inline">
                          in {parent.cidr}
                        </span>
                      ) : null}
                      {locked ? (
                        <span className="shrink-0 text-[11px] text-down">over limit</span>
                      ) : null}
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <p className="mt-1.5 text-xs text-muted">
          Only subnets with no smaller subnets under them are listed; a bigger one is scanned
          through those.
        </p>
      </div>

      <label className="flex items-center gap-2 text-sm text-fg">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => setEnabled(event.target.checked)}
          className="size-4 accent-[var(--color-accent)]"
        />
        Switched on
      </label>

      {error ? <p className="rounded-md bg-down/10 px-3 py-2 text-sm text-down">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          disabled={saving || !name.trim() || picked.size === 0}
          whyDisabled={
            !saving &&
            (!name.trim() ? "Give the schedule a name first." : "Tick at least one network first.")
          }
        >
          {saving ? "Saving…" : editing ? "Save changes" : "Create schedule"}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
