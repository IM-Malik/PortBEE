import {
  Copy,
  DatabaseBackup,
  GripVertical,
  History,
  KeyRound,
  Lock,
  MousePointerClick,
  Pencil,
  Play,
  Plus,
  StickyNote,
  Trash2,
  UserRound,
  UsersRound,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { RunProgress } from "@/components/backups/run-progress";
import { ButtonForm } from "@/components/buttons/button-form";
import { RunPanel } from "@/components/buttons/run-panel";
import { Badge } from "@/components/ui/badge";
import { Button as UiButton } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Field, Panel } from "@/components/ui/panel";
import { Status } from "@/components/ui/status";
import { runBackupJob } from "@/lib/backups/functions";
import { useBackupRun } from "@/lib/backups/use-backup-run";
import {
  cancelButtonRun,
  deleteButton,
  duplicateButton,
  reorderButtons,
  getButtonHistory,
  getButtonRun,
  getButtons,
  runButton,
  setButtonsNoAccess,
} from "@/lib/buttons/functions";
import { NO_ACCESS_MODES, runnersText, type NoAccessMode } from "@/lib/buttons/access";
import type { Button, ButtonRun, ButtonsView } from "@/lib/buttons/types";
import { isLocked } from "@/lib/edition";
import { refreshLicense } from "@/lib/license/use-license";
import { useSwitchLogin } from "@/lib/macfind/use-login";
import { useCan } from "@/lib/users/me";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";
import { formatDateTime } from "@/lib/dates";

const POLL_MS = 700;

function when(iso: string) {
  return formatDateTime(iso, iso);
}

const message = (err: unknown, fallback: string) => friendlyError(err, fallback);

/** True when the button runs only for some roles (and Admin). */
function limitedToRoles(button: Button): boolean {
  return button.access === "limited" || (button.roles?.length ?? 0) > 0;
}

/** "Only Admin and NetOps can run this." */
function runnersLine(button: Button): string {
  return `Only ${runnersText(button.runners ?? [])} can run this.`;
}

/** Why a button is locked by the license (the server checks the same), or null. */
function lockOf(view: ButtonsView, button: Button): string | null {
  // Its place in the saved order: hidden buttons still count.
  const index = button.position ?? view.buttons.indexOf(button);
  if (isLocked(index, view.limit))
    return `Over the ${view.limitName} limit of ${view.limit} buttons.`;
  if (view.deviceLimit !== null && button.devices.length > view.deviceLimit) {
    return `Runs on ${button.devices.length} devices; the ${view.limitName} allows ${view.deviceLimit} per button.`;
  }
  return null;
}

export function ButtonsPanel() {
  const canEdit = useCan("buttons", "manage");
  const canPress = useCan("buttons", "use");
  const login = useSwitchLogin();
  const [view, setView] = useState<ButtonsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<{ editing: Button | null } | null>(null);
  const [confirm, setConfirm] = useState<Button | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [run, setRun] = useState<ButtonRun | null>(null);
  const [history, setHistory] = useState<{ button: Button; runs: ButtonRun[] } | null>(null);
  const [tick, setTick] = useState(0);

  const load = useCallback(async () => {
    try {
      setView(await getButtons());
    } catch (err) {
      setError(message(err, "Could not load the buttons."));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  // Follow a running button: new log lines and results every moment until it is over.
  const runId = run?.id ?? null;
  const running = run?.state === "running";
  const next = run?.next ?? 0;
  useEffect(() => {
    if (!run || !running) return;
    const timer = window.setTimeout(() => {
      void getButtonRun({ data: { buttonId: run.buttonId, runId: run.id, from: next } })
        .then((latest) => {
          if (!latest) return;
          setRun((prev) =>
            prev && prev.id === latest.id ? { ...latest, log: [...prev.log, ...latest.log] } : prev,
          );
          if (latest.state !== "running") void load();
        })
        .catch(() => undefined)
        .finally(() => setTick((n) => n + 1));
    }, POLL_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `run` is read for its ids only; the ids and `next` decide when to ask again.
  }, [runId, running, next, tick]);

  // Buttons made for a Config Backups job run that job; its progress shows here like in Config Backups.
  const backup = useBackupRun(() => void load());
  const [backupHere, setBackupHere] = useState(false);

  /** typed: the login typed in the dialog (else the clicker's saved one); remember: save it for them on this button. */
  function startJob(button: Button, choice: LoginChoice = { typed: false, remember: false }) {
    if (!button.backupJobId) return;
    setError(null);
    setConfirm(null);
    setRun(null);
    setBackupHere(true);
    const askLogin = button.backupJob?.login === "ask";
    void backup.start(() =>
      runBackupJob({
        data: {
          id: button.backupJobId!,
          buttonId: button.id,
          ...(askLogin && choice.typed
            ? { username: login.username, password: login.password, remember: choice.remember }
            : {}),
        },
      }),
    );
  }

  async function start(button: Button, choice: LoginChoice) {
    setError(null);
    try {
      const started = await runButton({
        data: {
          id: button.id,
          ...(button.login.mode === "ask" && choice.typed
            ? { username: login.username, password: login.password, remember: choice.remember }
            : {}),
        },
      });
      // A login just saved shows on the card.
      if (button.login.mode === "ask" && choice.typed && choice.remember) void load();
      setConfirm(null);
      setHistory(null);
      setRun(started);
    } catch (err) {
      setError(message(err, "The button could not run."));
    }
  }

  // Arranging by dragging (admins): the order while dragging, and the button being dragged.
  const [order, setOrder] = useState<string[] | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);

  /** Moves a button to `to` in the order on screen (live, while dragging or with the arrow keys). */
  function moveTo(id: string, to: number): string[] {
    const ids = order ?? (view?.buttons ?? []).map((item) => item.id);
    const from = ids.indexOf(id);
    const target = Math.max(0, Math.min(ids.length - 1, to));
    if (from < 0 || from === target) return ids;
    const next = [...ids];
    next.splice(from, 1);
    next.splice(target, 0, id);
    setOrder(next);
    return next;
  }

  /** Saves the order on screen, if it changed. Shared by everyone. */
  async function saveOrder(ids: string[] | null = order) {
    setDragId(null);
    if (!ids || !view || ids.join() === view.buttons.map((item) => item.id).join()) {
      setOrder(null);
      return;
    }
    try {
      setView(await reorderButtons({ data: { ids } }));
      setNotice("The new order is saved.");
    } catch (err) {
      setError(message(err, "Could not save the order."));
    } finally {
      setOrder(null);
    }
  }

  /** Copies a button and opens the copy, so it can be renamed or changed right away. */
  async function duplicate(button: Button) {
    setError(null);
    try {
      const next = await duplicateButton({ data: { id: button.id } });
      setView(next);
      const copy = next.buttons.find((item) => item.id === next.copyId);
      if (copy) {
        setForm({ editing: copy });
        setNotice(`"${copy.name}" is a copy of "${button.name}". Change what you need and save.`);
      }
      void refreshLicense().catch(() => undefined);
    } catch (err) {
      setError(message(err, "Could not copy the button."));
    }
  }

  async function remove(button: Button) {
    setError(null);
    try {
      setView(await deleteButton({ data: { id: button.id } }));
      setNotice(`"${button.name}" was deleted.`);
      void refreshLicense().catch(() => undefined);
    } catch (err) {
      setError(message(err, "Could not delete the button."));
    } finally {
      setDeleting(null);
    }
  }

  async function showHistory(button: Button) {
    setError(null);
    try {
      setHistory({ button, runs: await getButtonHistory({ data: { id: button.id } }) });
    } catch (err) {
      setError(message(err, "Could not load the history."));
    }
  }

  if (!view)
    return error ? (
      <p className="text-sm text-down">{error}</p>
    ) : (
      <p className="text-sm text-muted">Loading…</p>
    );
  const full = view.limit !== null && view.buttons.length >= view.limit;
  // The switch for buttons someone may not run: for admins, once roles can be picked or a button has some.
  const showNoAccess = canEdit && (view.rolesOn || view.buttons.some(limitedToRoles));

  async function changeNoAccess(mode: NoAccessMode) {
    setError(null);
    try {
      setView(await setButtonsNoAccess({ data: { mode } }));
      setNotice(
        mode === "hide"
          ? "Buttons are now hidden from people who can't run them."
          : "Buttons people can't run now show greyed out, with who can run them.",
      );
    } catch (err) {
      setError(message(err, "Could not change the setting."));
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">
          {view.limit === null
            ? `${view.buttons.length} buttons`
            : `${view.buttons.length} of ${view.limit} buttons`}
          {view.deviceLimit !== null ? ` · up to ${view.deviceLimit} devices each` : ""}
          {canEdit && view.buttons.length > 1 ? (
            <span className="text-faint">
              {" "}
              · drag <GripVertical className="inline size-3.5 align-[-2px]" aria-hidden="true" /> to
              arrange, the order is shared
            </span>
          ) : null}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          {showNoAccess ? (
            <label
              className="flex items-center gap-2 text-sm text-muted"
              title="For everyone: how buttons show to people whose role can't run them. Admins always see every button."
            >
              Buttons without permission:
              <select
                value={view.noAccess}
                onChange={(event) => void changeNoAccess(event.target.value as NoAccessMode)}
                className="h-9 rounded-md border border-field bg-surface px-2 text-sm text-fg"
              >
                {NO_ACCESS_MODES.map((mode) => (
                  <option key={mode.id} value={mode.id}>
                    {mode.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {canEdit ? (
            <UiButton
              type="button"
              onClick={() => {
                setForm({ editing: null });
                setNotice(null);
              }}
              disabled={full}
              title={full ? `The ${view.limitName} allows up to ${view.limit} buttons.` : undefined}
            >
              <Plus aria-hidden="true" />
              New button
            </UiButton>
          ) : null}
        </div>
      </div>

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
        <ButtonForm
          editing={form.editing}
          deviceLimit={view.deviceLimit}
          limitName={view.limitName}
          rolesOn={view.rolesOn}
          roleChoices={view.roleChoices}
          onClose={() => setForm(null)}
          onSaved={(next, name) => {
            setView(next);
            setForm(null);
            setNotice(
              form.editing ? `"${name}" was saved.` : `"${name}" is ready. Click it to run.`,
            );
            void refreshLicense().catch(() => undefined);
          }}
        />
      ) : null}

      {confirm?.backupJobId ? (
        <ConfirmJob
          button={confirm}
          login={login}
          onCancel={() => setConfirm(null)}
          onRun={(choice) => startJob(confirm, choice)}
        />
      ) : confirm ? (
        <ConfirmRun
          button={confirm}
          login={login}
          onCancel={() => setConfirm(null)}
          onRun={(choice) => void start(confirm, choice)}
        />
      ) : null}

      {backup.error && backupHere ? (
        <p className="rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down">
          {backup.error}
        </p>
      ) : null}
      {backupHere && backup.run ? (
        <RunProgress
          run={backup.run}
          canCancel
          onCancel={() => void backup.cancel()}
          onDismiss={() => {
            backup.dismiss();
            setBackupHere(false);
          }}
        />
      ) : null}

      {run ? (
        <RunPanel
          run={run}
          onCancel={() => void cancelButtonRun({ data: { runId: run.id } }).catch(() => undefined)}
          onDismiss={() => setRun(null)}
        />
      ) : null}

      {/* Below: every button card the same size, whatever is in it, 1, 2 or 3 to a row by screen width. */}
      {view.buttons.length === 0 && !form ? (
        <Panel>
          <Empty title="No buttons yet">
            {canEdit
              ? "A button runs the commands you choose on the devices you choose, with one click. Press New button to start."
              : "An admin can make buttons here. Each one runs a set of commands on chosen devices with one click."}
          </Empty>
        </Panel>
      ) : (
        <div className="grid auto-rows-fr grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-3">
          {(order
            ? order
                .map((id) => view.buttons.find((item) => item.id === id))
                .filter((item): item is Button => Boolean(item))
            : view.buttons
          ).map((button, index) => {
            if (button.access === "limited") return <LimitedCard key={button.id} button={button} />;
            const job = button.backupJobId ? button.backupJob : undefined;
            const mayRun = canPress && button.canRun !== false;
            const locked =
              lockOf(view, button) ??
              (button.backupJobId
                ? job
                  ? job.locked
                  : "Its backup job was deleted in Config Backups."
                : null);
            const busy = button.backupJobId
              ? backup.running
              : run?.buttonId === button.id && run.state === "running";
            return (
              <section
                key={button.id}
                id={`button-card-${button.id}`}
                // While another card is dragged over this one, it takes this place.
                onDragOver={(event) => {
                  if (!dragId) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  if (dragId !== button.id) moveTo(dragId, index);
                }}
                onDrop={(event) => {
                  if (!dragId) return;
                  event.preventDefault();
                  void saveOrder();
                }}
                className={cn(
                  "pn-panel flex flex-col gap-3 rounded-lg border border-border bg-surface p-4 shadow-panel transition-opacity",
                  locked && "opacity-75",
                  dragId === button.id && "opacity-40 ring-2 ring-accent",
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <h3 className="flex min-w-0 items-center gap-1.5 text-base font-semibold leading-snug text-fg">
                    {canEdit ? (
                      <button
                        type="button"
                        id={`button-grip-${button.id}`}
                        draggable
                        onDragStart={(event) => {
                          setDragId(button.id);
                          event.dataTransfer.effectAllowed = "move";
                          event.dataTransfer.setData("text/plain", button.id);
                          const card = document.getElementById(`button-card-${button.id}`);
                          if (card) event.dataTransfer.setDragImage(card, 24, 24);
                        }}
                        onDragEnd={() => void saveOrder()}
                        onKeyDown={(event) => {
                          const steps: Record<string, number> = {
                            ArrowLeft: -1,
                            ArrowUp: -1,
                            ArrowRight: 1,
                            ArrowDown: 1,
                          };
                          const to =
                            event.key === "Home"
                              ? 0
                              : event.key === "End"
                                ? view.buttons.length - 1
                                : index + (steps[event.key] ?? 0);
                          if (!(event.key in steps) && event.key !== "Home" && event.key !== "End")
                            return;
                          event.preventDefault();
                          const next = moveTo(button.id, to);
                          void saveOrder(next).then(() =>
                            requestAnimationFrame(() =>
                              document.getElementById(`button-grip-${button.id}`)?.focus(),
                            ),
                          );
                        }}
                        aria-label={`Move ${button.name}: drag it, or use the arrow keys`}
                        title="Drag to move (or focus and use the arrow keys)"
                        className="-ml-1 shrink-0 cursor-grab rounded p-0.5 text-faint hover:bg-raised hover:text-fg active:cursor-grabbing"
                      >
                        <GripVertical className="size-4" aria-hidden="true" />
                      </button>
                    ) : null}
                    {locked ? (
                      <Lock
                        className="size-4 shrink-0 text-down"
                        aria-label={`Over the ${view.limitName} limit`}
                      />
                    ) : null}
                    <span className="line-clamp-2 break-words" title={button.name}>
                      {button.name}
                    </span>
                  </h3>
                  {button.backupJobId ? (
                    <Badge className="shrink-0 gap-1" title="Runs a Config Backups job">
                      <DatabaseBackup className="size-3" aria-hidden="true" />
                      Backup job
                    </Badge>
                  ) : button.login.mode === "saved" ? (
                    <Badge className="shrink-0 gap-1" title={`Runs as ${button.login.username}`}>
                      <KeyRound className="size-3" aria-hidden="true" />
                      Shared login
                    </Badge>
                  ) : (
                    <Badge className="shrink-0 gap-1" title="Whoever clicks types their own login">
                      <UserRound className="size-3" aria-hidden="true" />
                      Own login
                    </Badge>
                  )}
                </div>
                {button.backupJobId ? (
                  <p className="text-xs leading-relaxed text-muted">
                    {job
                      ? `Backs up ${job.devices === "all" ? "every device" : `${job.devices} ${job.devices === 1 ? "device" : "devices"}`} with the job "${job.name}"${job.login === "ask" ? ", with your device logins" : job.login === "own" ? ", with the job's own login" : ", with the shared device logins"}.`
                      : "Its backup job no longer exists."}
                    {job?.lastRun ? (
                      <span className="mt-1 block">
                        Last run {when(job.lastRun.at)}:{" "}
                        <span
                          className={job.lastRun.ok === job.lastRun.total ? "text-up" : "text-down"}
                        >
                          {job.lastRun.ok} of {job.lastRun.total} backed up
                        </span>
                      </span>
                    ) : null}
                  </p>
                ) : (
                  <p
                    className="line-clamp-2 text-xs leading-relaxed text-muted"
                    title={button.devices.map((device) => device.name || device.ip).join(", ")}
                  >
                    {button.commands.length} {button.commands.length === 1 ? "command" : "commands"}{" "}
                    on{" "}
                    {button.devices
                      .slice(0, 3)
                      .map((device) => device.name || device.ip)
                      .join(", ")}
                    {button.devices.length > 3 ? ` and ${button.devices.length - 3} more` : ""}
                  </p>
                )}
                {button.backupJobId ? null : button.lastRun ? (
                  <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
                    {button.lastRun.state === "running" ? (
                      <Status kind="idle">Running</Status>
                    ) : button.lastRun.ok === button.lastRun.total &&
                      button.lastRun.state === "done" &&
                      button.lastRun.flagged ? (
                      <Status kind="idle">Last run: check output</Status>
                    ) : button.lastRun.ok === button.lastRun.total &&
                      button.lastRun.state === "done" ? (
                      <Status kind="up">Last run OK</Status>
                    ) : (
                      <Status kind="down">
                        Last run: {button.lastRun.total - button.lastRun.ok} of{" "}
                        {button.lastRun.total} failed
                      </Status>
                    )}
                    <span>
                      {when(button.lastRun.startedAt)}
                      {button.lastRun.by ? ` by ${button.lastRun.by}` : ""}
                    </span>
                  </p>
                ) : (
                  <p className="text-xs text-faint">Never run</p>
                )}
                {locked ? <p className="text-xs text-down">{locked}</p> : null}
                {limitedToRoles(button) ? (
                  <p className="flex items-center gap-1.5 text-xs text-muted">
                    <UsersRound className="size-3.5 shrink-0" aria-hidden="true" />
                    {runnersLine(button)}
                  </p>
                ) : null}
                {button.login.mode === "ask" && (!button.backupJobId || job?.login === "ask") ? (
                  <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted">
                    <KeyRound className="size-3.5 shrink-0" aria-hidden="true" />
                    {button.myLogin ? (
                      <>
                        Runs with{" "}
                        {button.myLogin === "device logins" ? (
                          "each device's login"
                        ) : (
                          <span className="font-mono text-fg">{button.myLogin}</span>
                        )}
                        <button
                          type="button"
                          className="text-muted underline decoration-dotted underline-offset-2 hover:text-fg"
                          onClick={() => window.dispatchEvent(new Event("portbee:open-devices"))}
                        >
                          Logins
                        </button>
                      </>
                    ) : (
                      "Asks for a login: not every device has one on the Devices page"
                    )}
                  </p>
                ) : null}
                <div className="mt-auto flex flex-wrap items-center gap-1">
                  <UiButton
                    type="button"
                    className="min-w-20 flex-1"
                    disabled={Boolean(locked) || busy || !mayRun}
                    title={
                      !canPress
                        ? "Your role can look at buttons but not press them."
                        : !mayRun
                          ? runnersLine(button)
                          : undefined
                    }
                    onClick={() => {
                      setNotice(null);
                      setError(null);
                      // A backup job with the shared device logins backs up at once; anything else asks first.
                      if (button.backupJobId && job?.login === "account") startJob(button);
                      else setConfirm(button);
                    }}
                  >
                    <Play aria-hidden="true" />
                    {busy ? "Running…" : "Run"}
                  </UiButton>
                  {button.backupJobId ? null : (
                    <UiButton
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => void showHistory(button)}
                      aria-label={`History of ${button.name}`}
                      title="History"
                    >
                      <History aria-hidden="true" />
                    </UiButton>
                  )}
                  {canEdit ? (
                    <>
                      {button.backupJobId ? null : (
                        <UiButton
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={Boolean(
                            locked && isLocked(button.position ?? index, view.limit),
                          )}
                          onClick={() => {
                            setForm({ editing: button });
                            setNotice(null);
                          }}
                          aria-label={`Edit ${button.name}`}
                          title="Edit"
                        >
                          <Pencil aria-hidden="true" />
                        </UiButton>
                      )}
                      {button.backupJobId ? null : (
                        <UiButton
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={full}
                          onClick={() => void duplicate(button)}
                          aria-label={`Duplicate ${button.name}`}
                          title={
                            full
                              ? `The ${view.limitName} allows up to ${view.limit} buttons.`
                              : "Duplicate"
                          }
                        >
                          <Copy aria-hidden="true" />
                        </UiButton>
                      )}
                      {deleting === button.id ? (
                        <span className="flex w-full items-center gap-2 text-xs">
                          Delete "{button.name}" and its history?
                          <UiButton
                            type="button"
                            size="sm"
                            variant="destructive"
                            onClick={() => void remove(button)}
                          >
                            Delete
                          </UiButton>
                          <UiButton
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setDeleting(null)}
                          >
                            Keep
                          </UiButton>
                        </span>
                      ) : (
                        <UiButton
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setDeleting(button.id)}
                          aria-label={`Delete ${button.name}`}
                          title="Delete"
                        >
                          <Trash2 aria-hidden="true" />
                        </UiButton>
                      )}
                    </>
                  ) : null}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {history ? (
        <Panel
          title={`History of "${history.button.name}"`}
          actions={
            <UiButton type="button" size="sm" variant="ghost" onClick={() => setHistory(null)}>
              Close
            </UiButton>
          }
          bodyClassName="p-0"
        >
          {history.runs.length === 0 ? (
            <p className="px-4 py-6 text-center text-sm text-muted">This button has not run yet.</p>
          ) : (
            <ul className="divide-y divide-border">
              {history.runs.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => setRun(item)}
                    className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-left text-sm hover:bg-raised"
                  >
                    {item.state === "done" && item.ok === item.total && item.flagged ? (
                      <Status kind="idle">Check output</Status>
                    ) : item.state === "done" && item.ok === item.total ? (
                      <Status kind="up">OK</Status>
                    ) : item.state === "cancelled" ? (
                      <Status kind="idle">Cancelled</Status>
                    ) : (
                      <Status kind="down">{item.total - item.ok} failed</Status>
                    )}
                    <span className="text-fg">{when(item.startedAt)}</span>
                    <span className="text-muted">{item.by ? `by ${item.by}` : ""}</span>
                    <span className="ml-auto text-xs text-muted">
                      {item.ok}/{item.total} devices · show output
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      ) : null}
    </div>
  );
}

/** A button the signed-in person may not run: only its name and who can run it, greyed out. */
function LimitedCard({ button }: { button: Button }) {
  return (
    <section
      className="pn-panel flex flex-col gap-3 rounded-lg border border-dashed border-border bg-surface p-4 opacity-60"
      aria-label={`${button.name}: ${runnersLine(button)}`}
    >
      <h3 className="flex min-w-0 items-center gap-1.5 text-base font-semibold leading-snug text-fg">
        <Lock className="size-4 shrink-0 text-muted" aria-hidden="true" />
        <span className="line-clamp-2 break-words" title={button.name}>
          {button.name}
        </span>
      </h3>
      <p className="flex items-center gap-1.5 text-xs text-muted">
        <UsersRound className="size-3.5 shrink-0" aria-hidden="true" />
        {runnersLine(button)}
      </p>
      <div className="mt-auto flex">
        <UiButton type="button" className="min-w-20 flex-1" disabled title={runnersLine(button)}>
          <Play aria-hidden="true" />
          Run
        </UiButton>
      </div>
    </section>
  );
}

/** Runs a backup job from its button: says what it backs up, and asks for a login when the job does. */
function ConfirmJob({
  button,
  login,
  onCancel,
  onRun,
}: {
  button: Button;
  login: ReturnType<typeof useSwitchLogin>;
  onCancel: () => void;
  onRun: (choice: LoginChoice) => void;
}) {
  const job = button.backupJob;
  const needsLogin = job?.login === "ask";
  const [typing, setTyping] = useState(!button.myLogin);
  const [remember, setRemember] = useState(true);
  const ready = !needsLogin || !typing || login.ready;
  return (
    <Modal label={`Run "${button.name}"?`} onClose={onCancel}>
      <Panel
        title={
          <span className="flex items-center gap-2 text-base">
            <MousePointerClick className="size-5 shrink-0 text-accent" aria-hidden="true" />
            Run "{button.name}"?
          </span>
        }
        className="border-accent shadow-2xl"
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) onRun({ typed: needsLogin && typing, remember });
          }}
        >
          <p className="text-sm text-fg">
            This backs up {job?.devices === "all" ? "every device" : `${job?.devices ?? 0} devices`}{" "}
            with the Config Backups job <span className="font-semibold">"{job?.name}"</span>. The
            copies are saved like any backup and show in Browse backups.
          </p>
          {needsLogin ? (
            <OwnLogin
              button={button}
              login={login}
              typing={typing}
              onTyping={setTyping}
              remember={remember}
              onRemember={setRemember}
            />
          ) : (
            <p className="text-xs text-muted">
              {job?.login === "own"
                ? "Runs with the job's own login."
                : "Runs with each device's shared login (Devices → Logins)."}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
            <UiButton type="button" variant="secondary" onClick={onCancel}>
              Cancel
            </UiButton>
            <UiButton type="submit" disabled={!ready} autoFocus={!needsLogin || !typing}>
              <Play aria-hidden="true" />
              {`Back up ${button.devices.length} ${button.devices.length === 1 ? "device" : "devices"}`}
            </UiButton>
          </div>
        </form>
      </Panel>
    </Modal>
  );
}

/** "Run these?": the devices and the exact commands, and the clicker's login when the button asks for one. */
function ConfirmRun({
  button,
  login,
  onCancel,
  onRun,
}: {
  button: Button;
  login: ReturnType<typeof useSwitchLogin>;
  onCancel: () => void;
  onRun: (choice: LoginChoice) => void;
}) {
  const needsLogin = button.login.mode === "ask";
  const [typing, setTyping] = useState(!button.myLogin);
  const [remember, setRemember] = useState(true);
  const ready = !needsLogin || !typing || login.ready;
  return (
    <Modal
      label={`Run "${button.name}"?`}
      onClose={onCancel}
      className={button.note ? "w-[min(66rem,calc(100vw-2rem))]" : undefined}
    >
      <div className="flex flex-col gap-3 md:flex-row md:items-start">
        {/* First, so it is read before the commands; shown on the right on wide screens. */}
        {button.note ? <RunNote note={button.note} /> : null}
        <div className="min-w-0 flex-1">
          <Panel
            title={
              <span className="flex items-center gap-2 text-base">
                <MousePointerClick className="size-5 shrink-0 text-accent" aria-hidden="true" />
                Run "{button.name}"?
              </span>
            }
            className="border-accent shadow-2xl"
          >
            <form
              className="flex flex-col gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (ready) onRun({ typed: needsLogin && typing, remember });
              }}
            >
              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted">
                    On{" "}
                    {button.devices.length === 1
                      ? "this device"
                      : `these ${button.devices.length} devices, one after another`}
                  </p>
                  <ul className="max-h-48 overflow-auto rounded-md border border-border px-3 py-2 text-sm">
                    {button.devices.map((device) => (
                      <li key={device.ip} className="flex gap-2">
                        <span className="text-fg">{device.name || device.ip}</span>
                        {device.name ? (
                          <span className="font-mono text-xs leading-5 text-muted">
                            {device.ip}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted">
                    {button.commands.length === 1
                      ? "This command"
                      : `These ${button.commands.length} commands`}
                    , exactly as written
                  </p>
                  <pre className="max-h-48 overflow-auto rounded-md border border-border bg-raised/50 px-3 py-2 font-mono text-[13px] leading-relaxed text-fg">
                    {button.commands.join("\n")}
                  </pre>
                </div>
              </div>
              {needsLogin ? (
                <OwnLogin
                  button={button}
                  login={login}
                  typing={typing}
                  onTyping={setTyping}
                  remember={remember}
                  onRemember={setRemember}
                />
              ) : (
                <p className="text-xs text-muted">
                  Runs with the login everyone uses on this button (
                  {button.login.mode === "saved" ? button.login.username : ""}).
                </p>
              )}
              <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
                <UiButton type="button" variant="secondary" onClick={onCancel}>
                  Cancel
                </UiButton>
                <UiButton type="submit" disabled={!ready} autoFocus={!needsLogin || !typing}>
                  <Play aria-hidden="true" />
                  {button.devices.length === 1
                    ? "Run on this device"
                    : `Run on ${button.devices.length} devices`}
                </UiButton>
              </div>
            </form>
          </Panel>
        </div>
      </div>
    </Modal>
  );
}

/** The button's note, next to "Run these?" (above it on a narrow screen). */
function RunNote({ note }: { note: string }) {
  return (
    <aside
      aria-label="Note: read before running"
      className="pn-run-note rounded-xl border-[3px] border-side-accent bg-accent-soft p-4 shadow-2xl md:order-last md:w-80 md:shrink-0"
    >
      <p className="mb-3 flex items-center gap-2.5 text-base font-bold text-fg">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg">
          <StickyNote className="size-4" aria-hidden="true" />
        </span>
        Read before running
      </p>
      <p className="whitespace-pre-wrap break-words text-[15px] font-medium leading-relaxed text-fg">
        {note}
      </p>
    </aside>
  );
}

/** What the run dialog decided about the login: typed now (else the saved one), and whether to keep it. */
type LoginChoice = { typed: boolean; remember: boolean };

/**
 * The clicker's own login on a button where each person uses theirs: the one they saved on this
 * button, or the boxes to type it (saved for them only when "Remember" is ticked).
 */
function OwnLogin({
  button,
  login,
  typing,
  onTyping,
  remember,
  onRemember,
}: {
  button: Button;
  login: ReturnType<typeof useSwitchLogin>;
  typing: boolean;
  onTyping: (next: boolean) => void;
  remember: boolean;
  onRemember: (next: boolean) => void;
}) {
  // Start from the username saved on this button, when changing it.
  useEffect(() => {
    if (typing && button.myLogin && button.myLogin !== "device logins" && !login.username)
      login.setUsername(button.myLogin);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typing]);
  if (button.myLogin && !typing) {
    return (
      <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted">
        <KeyRound className="size-4 shrink-0" aria-hidden="true" />
        Runs with{" "}
        {button.myLogin === "device logins" ? (
          "each device's login"
        ) : (
          <>
            the device login <span className="font-mono text-fg">{button.myLogin}</span>
          </>
        )}
        <button
          type="button"
          className="text-accent underline-offset-2 hover:underline"
          onClick={() => onTyping(true)}
        >
          Use another
        </button>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="grid max-w-md grid-cols-2 gap-2">
        <Field label="Your device username">
          <Input
            value={login.username}
            onChange={(event) => login.setUsername(event.target.value)}
            autoComplete="username"
            spellCheck={false}
          />
        </Field>
        <Field label="Password">
          <Input
            type="password"
            value={login.password}
            onChange={(event) => login.setPassword(event.target.value)}
            autoComplete="current-password"
          />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-sm text-fg">
        <input
          type="checkbox"
          checked={remember}
          onChange={(event) => onRemember(event.target.checked)}
          className="size-4"
        />
        Keep it as my own login for these devices
      </label>
      <p className="text-xs text-muted">
        {remember
          ? "Saved encrypted on the server as one of your own device logins (Devices → Logins). Nobody else sees or uses it, and next time it just runs."
          : "Used for this run only."}
        {button.myLogin ? (
          <>
            {" "}
            <button
              type="button"
              className="text-accent underline-offset-2 hover:underline"
              onClick={() => onTyping(false)}
            >
              Use{" "}
              {button.myLogin === "device logins"
                ? "the device logins"
                : `the device login (${button.myLogin})`}
            </button>
          </>
        ) : null}
      </p>
    </div>
  );
}
