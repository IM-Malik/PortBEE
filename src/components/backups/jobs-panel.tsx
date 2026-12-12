import {
  CalendarClock,
  KeyRound,
  ListChecks,
  MousePointerClick,
  Pencil,
  Play,
  Plus,
  Trash2,
  UserRound,
} from "lucide-react";
import { useState } from "react";
import { AdvancedSection } from "@/components/advanced-section";
import { DevicePicker } from "@/components/device-picker";
import { LockedNote } from "@/components/locked-note";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { Textarea } from "@/components/ui/textarea";
import {
  deleteBackupJob,
  getBackupJobs,
  saveBackupJob,
  setBackupJobEnabled,
} from "@/lib/backups/functions";
import type {
  BackupJobInput,
  BackupJobView,
  BackupJobsView,
  CommandSet,
  JobLogin,
  Schedule,
} from "@/lib/backups/types";
import { makeButtonForJob } from "@/lib/buttons/functions";
import type { InventoryView } from "@/lib/devices/types";
import { FEATURES } from "@/lib/edition";
import { useSwitchLogin } from "@/lib/macfind/use-login";
import { supports, vendorProfile, VENDORS, type VendorId } from "@/lib/vendors/catalog";
import { cn } from "@/lib/utils";
import { formatDateTime } from "@/lib/dates";
import { friendlyError } from "@/lib/errors";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const selectClass =
  "h-9 w-full min-w-0 rounded-md border border-field bg-surface px-2 text-sm text-fg";

function when(iso: string | null) {
  return formatDateTime(iso);
}

function scheduleText(schedule: Schedule) {
  return `${schedule.frequency === "daily" ? "Every day" : `Every ${DAYS[schedule.weekday]}`} at ${schedule.time}`;
}

function devicesText(job: BackupJobView) {
  return job.devices === "all"
    ? "Every device"
    : `${job.devices.length} ${job.devices.length === 1 ? "device" : "devices"}`;
}

/**
 * Saved backup jobs (Pro): manual jobs, each a button that backs up its devices, and scheduled
 * jobs, each with its own devices, schedule and on/off switch.
 */
export function JobsPanel({
  view,
  inventory,
  canEdit,
  canRun = true,
  scheduleOn,
  running,
  defaultCommands,
  commandsOn,
  onView,
  onRun,
}: {
  view: BackupJobsView;
  /** The default commands per vendor (Backup settings → Advanced settings), which a job's own commands start from. */
  defaultCommands: CommandSet | null;
  /** The license allows commands other than the standard ones. */
  commandsOn: boolean;
  inventory: InventoryView | null;
  canEdit: boolean;
  /** May run jobs (Config Backups at Use). */
  canRun?: boolean;
  /** The license allows scheduling. */
  scheduleOn: boolean;
  /** A backup is running (only one runs at a time). */
  running: boolean;
  onView: (next: BackupJobsView) => void;
  /** Starts a job; the login comes along for a job that asks for one. */
  onRun: (job: BackupJobView, login: { username: string; password: string } | null) => void;
}) {
  const [form, setForm] = useState<{
    kind: "manual" | "scheduled";
    editing: BackupJobView | null;
  } | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [making, setMaking] = useState<{ id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const login = useSwitchLogin();

  async function act(job: () => Promise<BackupJobsView | null>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await job();
      if (next) onView(next);
      setNotice(done);
      return true;
    } catch (err) {
      setError(friendlyError(err, "Could not change the backup job. Try again."));
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (view.limit === 0 && view.jobs.length === 0) {
    return (
      <Panel>
        <LockedNote feature={FEATURES.scheduledBackups}>
          Saved backup jobs: manual jobs that back up a chosen set of devices with one click, and
          scheduled jobs that back them up every day or week on their own. Back up now (above) works
          without a license.
        </LockedNote>
      </Panel>
    );
  }

  const full = view.limit !== null && view.jobs.length >= view.limit;
  // Why a job can't run, said short on its card (the full reason is its tooltip).
  const pausedText = () =>
    view.licenseEnded
      ? "Paused: license ended. Renew it in Settings → License to run this job again."
      : view.limit === 0
        ? "Paused: saved jobs need PortBee Pro or Enterprise."
        : `Paused: over the ${view.limitName} limit.`;
  const jobCount = (n: number) => `${n} ${n === 1 ? "job" : "jobs"}`;
  const manual = view.jobs.filter((job) => job.kind === "manual");
  const scheduled = view.jobs.filter((job) => job.kind === "scheduled");

  const card = (job: BackupJobView) => {
    const last = job.lastRun;
    return (
      <div
        key={job.id}
        className={cn(
          "flex flex-col gap-2 rounded-lg border border-border bg-surface p-3",
          job.locked && "opacity-75",
        )}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="break-words text-sm font-semibold text-fg">{job.name}</p>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
              <span>{devicesText(job)}</span>
              {job.schedule ? (
                <span className="inline-flex items-center gap-1">
                  <CalendarClock className="size-3" aria-hidden="true" />
                  {scheduleText(job.schedule)}
                </span>
              ) : null}
              {job.login === "account" ? (
                <Badge className="gap-1">
                  <KeyRound className="size-3" aria-hidden="true" />
                  Backup account
                </Badge>
              ) : job.login === "own" ? (
                <Badge className="gap-1" title={`Logs in as ${job.ownLogin?.username ?? ""}`}>
                  <KeyRound className="size-3" aria-hidden="true" />
                  Own login: {job.ownLogin?.username}
                </Badge>
              ) : (
                <Badge className="gap-1">
                  <UserRound className="size-3" aria-hidden="true" />
                  Own login
                </Badge>
              )}
              {job.commands ? (
                <Badge
                  className="gap-1"
                  title={Object.entries(job.commands)
                    .map(
                      ([vendor, list]) =>
                        `${vendorProfile(vendor as VendorId).short}: ${list.join(", ")}`,
                    )
                    .join("\n")}
                >
                  <ListChecks className="size-3" aria-hidden="true" />
                  Own commands
                </Badge>
              ) : null}
            </p>
          </div>
          {job.schedule ? (
            <label
              className={cn(
                "flex items-center gap-2 text-sm",
                canEdit ? "cursor-pointer" : "cursor-default",
              )}
            >
              <span className={job.schedule.enabled ? "font-medium text-up" : "text-muted"}>
                {job.schedule.enabled ? "On" : "Off"}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={job.schedule.enabled}
                aria-label={`Schedule of ${job.name}`}
                disabled={!canEdit || busy || Boolean(job.locked && !job.schedule.enabled)}
                onClick={() =>
                  void act(
                    () =>
                      setBackupJobEnabled({
                        data: { id: job.id, enabled: !job.schedule!.enabled },
                      }),
                    `"${job.name}" is ${job.schedule!.enabled ? "off" : "on"}.`,
                  )
                }
                className={cn(
                  "relative h-5 w-9 rounded-full transition-colors disabled:opacity-50",
                  job.schedule.enabled ? "bg-up-led" : "bg-border-strong",
                )}
              >
                <span
                  className={cn(
                    "absolute top-0.5 size-4 rounded-full bg-white shadow transition-[left]",
                    job.schedule.enabled ? "left-[1.125rem]" : "left-0.5",
                  )}
                />
              </button>
            </label>
          ) : null}
        </div>
        <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted">
          {job.schedule?.enabled && job.nextRun && !job.locked ? (
            <span>Next run {when(job.nextRun)}</span>
          ) : null}
          {last ? (
            <span>
              Last run {when(last.at)}:{" "}
              <span
                className={
                  last.ok === last.total && last.state === "done" ? "text-up" : "text-down"
                }
              >
                {last.ok} of {last.total} backed up
              </span>
            </span>
          ) : (
            <span>Never run</span>
          )}
        </p>
        {job.locked ? (
          <p className="text-xs font-medium text-down" title={job.locked}>
            {pausedText()}
          </p>
        ) : null}
        {job.login === "account" && !view.hasAccount ? (
          <p className="text-xs text-idle">
            Uses the shared device logins, and none is saved yet (Devices → Logins).
          </p>
        ) : null}

        {asking === job.id ? (
          <form
            className="flex flex-wrap items-end gap-2 rounded-md bg-raised/60 p-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!login.ready) return;
              setAsking(null);
              onRun(job, { username: login.username, password: login.password });
            }}
          >
            <Field label="Your device username" className="min-w-32 flex-1">
              <Input
                value={login.username}
                onChange={(event) => login.setUsername(event.target.value)}
                autoComplete="username"
                spellCheck={false}
              />
            </Field>
            <Field label="Password" className="min-w-32 flex-1">
              <Input
                type="password"
                value={login.password}
                onChange={(event) => login.setPassword(event.target.value)}
                autoComplete="current-password"
              />
            </Field>
            <Button
              type="submit"
              size="sm"
              className="h-9"
              disabled={!login.ready}
              whyDisabled="Add the device login first."
            >
              <Play aria-hidden="true" />
              Run now
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-9"
              onClick={() => setAsking(null)}
            >
              Cancel
            </Button>
          </form>
        ) : null}

        {making?.id === job.id ? (
          <form
            className="flex flex-wrap items-end gap-2 rounded-md bg-raised/60 p-2"
            onSubmit={(event) => {
              event.preventDefault();
              void act(async () => {
                await makeButtonForJob({ data: { jobId: job.id, name: making.name } });
                setMaking(null);
                // The job now has its button, so "Create button" goes away.
                return getBackupJobs();
              }, `The button "${making.name.trim()}" is in Buttons. It runs this job.`);
            }}
          >
            <Field label="Button name" className="min-w-48 flex-1">
              <Input
                value={making.name}
                onChange={(event) => setMaking({ id: job.id, name: event.target.value })}
                maxLength={60}
                autoFocus
              />
            </Field>
            <Button
              type="submit"
              size="sm"
              className="h-9"
              disabled={busy || !making.name.trim()}
              whyDisabled={!busy && "Give the job a name first."}
            >
              Create button
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-9"
              onClick={() => setMaking(null)}
            >
              Cancel
            </Button>
          </form>
        ) : null}

        {deleting === job.id ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-fg">
              Delete "{job.name}"? Buttons made for it in Buttons are deleted too. Saved backups
              stay.
            </span>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={() =>
                void act(() => deleteBackupJob({ data: { id: job.id } }), "Job deleted.").then(() =>
                  setDeleting(null),
                )
              }
            >
              Delete
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setDeleting(null)}>
              Keep
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1">
            {canRun ? (
              <Button
                type="button"
                size="sm"
                variant={job.kind === "manual" ? "default" : "secondary"}
                disabled={running || Boolean(job.locked)}
                onClick={() => (job.login === "ask" ? setAsking(job.id) : onRun(job, null))}
              >
                <Play aria-hidden="true" />
                Run now
              </Button>
            ) : null}
            {canEdit && job.kind === "manual" && !job.hasButton ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={Boolean(job.locked)}
                onClick={() => setMaking({ id: job.id, name: `Back up ${job.name}` })}
                title="Add a button for this job to Buttons"
              >
                <MousePointerClick aria-hidden="true" />
                Create button
              </Button>
            ) : null}
            {canEdit ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="ml-auto w-8 px-0"
                  disabled={Boolean(job.locked)}
                  aria-label={`Edit ${job.name}`}
                  title="Edit"
                  onClick={() => setForm({ kind: job.kind, editing: job })}
                >
                  <Pencil aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="w-8 px-0"
                  aria-label={`Delete ${job.name}`}
                  title="Delete"
                  onClick={() => setDeleting(job.id)}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </>
            ) : null}
          </div>
        )}
      </div>
    );
  };

  const section = (
    title: string,
    hint: string,
    jobs: BackupJobView[],
    kind: "manual" | "scheduled",
    locked: boolean,
  ) => (
    <Panel
      title={
        <span className="flex items-baseline gap-2">
          {title}
          <span className="text-xs font-normal text-muted">{jobs.length}</span>
        </span>
      }
      actions={
        canEdit && !locked ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={full}
            onClick={() => setForm({ kind, editing: null })}
          >
            <Plus aria-hidden="true" />
            {kind === "manual" ? "Manual job" : "Scheduled job"}
          </Button>
        ) : null
      }
    >
      {locked && jobs.length === 0 ? (
        <LockedNote feature={FEATURES.scheduledBackups}>
          Scheduled jobs back up their devices every day or week on their own.
        </LockedNote>
      ) : jobs.length === 0 ? (
        <Empty title={kind === "manual" ? "No manual jobs yet" : "No scheduled jobs yet"}>
          {hint}
        </Empty>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(18rem,1fr))] gap-3">
          {jobs.map(card)}
        </div>
      )}
    </Panel>
  );

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-muted">
        {view.limit === null || view.limit === 0
          ? jobCount(view.jobs.length)
          : `${view.jobs.length} of ${jobCount(view.limit)}`}{" "}
        (manual and scheduled together).
        {view.licenseEnded && view.jobs.length > 0 ? (
          <span className="font-medium text-down">
            {" "}
            The license ended, so these jobs are paused and nothing is being backed up on a
            schedule.
          </span>
        ) : full && view.limit !== 0 ? (
          <span className="text-idle"> The {view.limitName} allows no more.</span>
        ) : null}
      </p>
      {error ? (
        <p className="rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="rounded-md border border-up/30 bg-up/10 px-3 py-2 text-sm text-up">
          {notice}
        </p>
      ) : null}
      {form ? (
        <JobForm
          key={form.editing?.id ?? `new-${form.kind}`}
          kind={form.kind}
          editing={form.editing}
          inventory={inventory}
          hasAccount={view.hasAccount}
          defaultCommands={defaultCommands}
          commandsOn={commandsOn}
          busy={busy}
          onCancel={() => setForm(null)}
          onSave={(input) =>
            void act(
              () => saveBackupJob({ data: input }),
              form.editing ? "Job saved." : `Job "${input.name.trim()}" created.`,
            ).then((ok) => {
              if (ok) setForm(null);
            })
          }
        />
      ) : null}
      {section(
        "Manual jobs",
        "A manual job backs up a chosen set of devices when you click it, like a saved Back up now.",
        manual,
        "manual",
        false,
      )}
      {section(
        "Scheduled jobs",
        "A scheduled job backs up its devices every day or week, with their shared device logins or its own login. Switch each one on or off.",
        scheduled,
        "scheduled",
        !scheduleOn,
      )}
    </div>
  );
}

/** Create a job, or edit one: its name, devices, login, commands, and schedule (scheduled jobs). */
function JobForm({
  kind,
  editing,
  inventory,
  hasAccount,
  defaultCommands,
  commandsOn,
  busy,
  onSave,
  onCancel,
}: {
  kind: "manual" | "scheduled";
  editing: BackupJobView | null;
  inventory: InventoryView | null;
  hasAccount: boolean;
  defaultCommands: CommandSet | null;
  commandsOn: boolean;
  busy: boolean;
  onSave: (input: BackupJobInput) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(editing?.name ?? "");
  const [all, setAll] = useState(editing ? editing.devices === "all" : false);
  const [picked, setPicked] = useState<string[]>(
    editing && editing.devices !== "all" ? editing.devices : [],
  );
  const [login, setLogin] = useState<JobLogin>(
    editing
      ? kind === "scheduled" && editing.login === "ask"
        ? "account"
        : editing.login
      : hasAccount
        ? "account"
        : kind === "manual"
          ? "ask"
          : "own",
  );
  const [ownUser, setOwnUser] = useState(editing?.ownLogin?.username ?? "");
  const [ownPass, setOwnPass] = useState("");
  // The saved password is never sent to the browser; left empty, it is kept.
  const hasSavedPass = editing?.login === "own" && Boolean(editing.ownLogin);
  const [ownCommands, setOwnCommands] = useState(Boolean(editing?.commands));
  const [commandText, setCommandText] = useState<Partial<Record<VendorId, string>>>(() => {
    const out: Partial<Record<VendorId, string>> = {};
    for (const vendor of VENDORS)
      out[vendor.id] = (
        editing?.commands?.[vendor.id] ??
        defaultCommands?.[vendor.id] ??
        vendor.backup.defaultCommands
      ).join("\n");
    return out;
  });
  const [schedule, setSchedule] = useState<Schedule>(
    editing?.schedule ?? { enabled: true, frequency: "daily", time: "02:00", weekday: 1 },
  );
  // The vendors among this job's devices: each gets its own list of commands.
  const jobVendors: VendorId[] = (() => {
    const devices = (inventory?.devices ?? []).filter((device) =>
      supports(device.vendor, "configBackup"),
    );
    const chosen = all ? devices : devices.filter((device) => picked.includes(device.ip));
    const found = new Set(chosen.map((device) => device.vendor));
    return VENDORS.map((vendor) => vendor.id).filter((id) => found.has(id));
  })();
  const loginReady = login !== "own" || (ownUser.trim() !== "" && (ownPass !== "" || hasSavedPass));

  return (
    <Panel
      title={
        editing
          ? `Change "${editing.name}"`
          : kind === "manual"
            ? "New manual job"
            : "New scheduled job"
      }
      className="border-accent"
    >
      <form
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          const commands: Partial<Record<VendorId, string[]>> = {};
          for (const vendor of jobVendors)
            commands[vendor] = (commandText[vendor] ?? "")
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean);
          onSave({
            id: editing?.id,
            name,
            kind,
            devices: all ? "all" : picked,
            login,
            ownLogin: login === "own" ? { username: ownUser, password: ownPass } : null,
            commands: ownCommands ? commands : null,
            schedule: kind === "scheduled" ? schedule : null,
          });
        }}
      >
        <Field
          label="Name"
          hint={
            kind === "manual"
              ? "Like “Core switches” or “Building A”."
              : "Like “Nightly, all devices” or “Firewalls weekly”."
          }
        >
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={60}
            autoFocus={!editing}
          />
        </Field>

        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium text-fg">Devices</span>
          <label className="flex items-center gap-2 text-sm text-fg">
            <input type="radio" checked={all} onChange={() => setAll(true)} />
            Every device, including ones added later
          </label>
          <label className="flex items-center gap-2 text-sm text-fg">
            <input type="radio" checked={!all} onChange={() => setAll(false)} />
            Chosen devices ({picked.length})
          </label>
          {!all && inventory ? (
            <div className="max-h-72 overflow-auto rounded-md border border-border px-2 py-1.5">
              <DevicePicker
                view={inventory}
                selected={picked}
                onChange={setPicked}
                foldKey="backup-job"
                include={(device) => supports(device.vendor, "configBackup")}
                showVendor
              />
            </div>
          ) : null}
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium text-fg">Login on the devices</span>
          <label className="flex items-start gap-2 text-sm text-fg">
            <input
              type="radio"
              checked={login === "account"}
              onChange={() => setLogin("account")}
              className="mt-1"
            />
            <span>
              Each device's shared login
              <span className="block text-xs text-muted">
                The shared logins on the Devices page (Logins).{" "}
                {hasAccount ? "" : "None is saved yet."}
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm text-fg">
            <input
              type="radio"
              checked={login === "own"}
              onChange={() => setLogin("own")}
              className="mt-1"
            />
            <span>
              This job's own login
              <span className="block text-xs text-muted">
                Typed here and saved encrypted with the job. Only this job uses it.
              </span>
            </span>
          </label>
          {login === "own" ? (
            <div className="grid max-w-md grid-cols-2 gap-2 pl-6">
              <Field label="Username">
                <Input
                  value={ownUser}
                  onChange={(event) => setOwnUser(event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={80}
                />
              </Field>
              <Field label="Password">
                <Input
                  type="password"
                  value={ownPass}
                  onChange={(event) => setOwnPass(event.target.value)}
                  autoComplete="new-password"
                  placeholder={hasSavedPass ? "Saved, leave empty to keep it." : undefined}
                />
              </Field>
            </div>
          ) : null}
          {kind === "manual" ? (
            <label className="flex items-start gap-2 text-sm text-fg">
              <input
                type="radio"
                checked={login === "ask"}
                onChange={() => setLogin("ask")}
                className="mt-1"
              />
              <span>
                Ask whoever clicks
                <span className="block text-xs text-muted">
                  Each person's device logins (their own first, then the shared ones), or one they
                  type when they click.
                </span>
              </span>
            </label>
          ) : null}
          <p className="text-xs text-muted">
            Whichever login, it only needs to read the config: the job runs nothing but commands
            that read (show and the like).
          </p>
        </div>

        {kind === "manual" ? null : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="How often">
              <select
                value={schedule.frequency}
                onChange={(event) =>
                  setSchedule({
                    ...schedule,
                    frequency: event.target.value as Schedule["frequency"],
                  })
                }
                className={selectClass}
              >
                <option value="daily">Every day</option>
                <option value="weekly">Every week</option>
              </select>
            </Field>
            {schedule.frequency === "weekly" ? (
              <Field label="On">
                <select
                  value={schedule.weekday}
                  onChange={(event) =>
                    setSchedule({ ...schedule, weekday: Number(event.target.value) })
                  }
                  className={selectClass}
                >
                  {DAYS.map((day, index) => (
                    <option key={day} value={index}>
                      {day}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}
            <Field label="At (server time)">
              <Input
                type="time"
                value={schedule.time}
                onChange={(event) => setSchedule({ ...schedule, time: event.target.value })}
              />
            </Field>
            <label className="flex items-center gap-2 text-sm text-fg sm:col-span-3">
              <input
                type="checkbox"
                checked={schedule.enabled}
                onChange={(event) => setSchedule({ ...schedule, enabled: event.target.checked })}
                className="size-4"
              />
              On (runs on its schedule)
            </label>
          </div>
        )}

        <AdvancedSection
          summary={ownCommands ? "This job's own commands" : "Default commands"}
          defaultOpen={Boolean(editing?.commands)}
          locked="Commands of this job's own, instead of the default ones."
        >
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium text-fg">Commands</span>
            <label className="flex items-start gap-2 text-sm text-fg">
              <input
                type="radio"
                checked={!ownCommands}
                onChange={() => setOwnCommands(false)}
                className="mt-1"
              />
              <span>
                The default commands
                <span className="block text-xs text-muted">
                  The ones set for each vendor in Backup settings → Advanced settings, as they are
                  when the job runs.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-fg">
              <input
                type="radio"
                checked={ownCommands}
                onChange={() => setOwnCommands(true)}
                disabled={!commandsOn && !ownCommands}
                className="mt-1"
              />
              <span>
                This job's own commands
                <span className="block text-xs text-muted">
                  {commandsOn
                    ? "Typed here, one per line. Only commands that read are allowed."
                    : "Custom backup commands need PortBee Pro or Enterprise."}
                </span>
              </span>
            </label>
            {ownCommands ? (
              jobVendors.length === 0 ? (
                <p className="pl-6 text-xs text-muted">
                  Choose the job's devices first: each vendor among them gets its own list.
                </p>
              ) : (
                <div className="grid gap-3 pl-6 md:grid-cols-2">
                  {jobVendors.map((vendor) => {
                    const profile = vendorProfile(vendor);
                    return (
                      <Field
                        key={vendor}
                        label={`${profile.short} commands`}
                        hint={`Allowed: ${profile.backup.allowedText}.`}
                      >
                        <Textarea
                          value={commandText[vendor] ?? ""}
                          onChange={(event) =>
                            setCommandText({ ...commandText, [vendor]: event.target.value })
                          }
                          rows={Math.min(
                            12,
                            Math.max(4, (commandText[vendor] ?? "").split("\n").length + 1),
                          )}
                          spellCheck={false}
                          className="font-mono text-xs"
                          aria-label={`${profile.short} commands for this job`}
                        />
                      </Field>
                    );
                  })}
                </div>
              )
            ) : null}
          </div>
        </AdvancedSection>

        <div className="flex gap-2">
          <Button
            type="submit"
            disabled={busy || !name.trim() || (!all && picked.length === 0) || !loginReady}
            whyDisabled={
              !busy &&
              (!name.trim()
                ? "Give the job a name first."
                : !all && picked.length === 0
                  ? "Tick at least one device first."
                  : !loginReady
                    ? "Add the device login first."
                    : null)
            }
          >
            {editing ? "Save" : "Create job"}
          </Button>
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Panel>
  );
}
