import {
  CheckCircle2,
  CloudUpload,
  HardDrive,
  Pencil,
  PlugZap,
  Plus,
  RefreshCw,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { LockedNote } from "@/components/locked-note";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { SyncMounts } from "@/components/storage/sync-mounts";
import { useMe } from "@/lib/users/me";
import { Field, Panel } from "@/components/ui/panel";
import { Textarea } from "@/components/ui/textarea";
import { FEATURES } from "@/lib/edition";
import {
  getStorage,
  removeStorageSettings,
  saveStorageSettings,
  setStorageMode,
  skipBringingBack,
  syncStorageNow,
  testStorageSettings,
  findShareMounts,
  type StoragePage,
} from "@/lib/storage/functions";
import {
  DEFAULT_TARGET,
  describePlace,
  STORAGE_KINDS,
  STORAGE_MODES,
  type SecretName,
  type StorageMode,
  type StoragePlaceView,
  type StorageStep,
  type StorageTarget,
  type StorageView,
} from "@/lib/storage/types";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";
import { formatDateTime } from "@/lib/dates";

const selectClass =
  "h-9 w-full min-w-0 rounded-md border border-field bg-surface px-2 text-sm text-fg";

const message = (err: unknown, fallback: string) => friendlyError(err, fallback);

function when(iso: string | null) {
  return formatDateTime(iso, "never");
}

function Steps({ steps }: { steps: StorageStep[] }) {
  return (
    <ul className="space-y-1.5 text-sm">
      {steps.map((step, index) => (
        <li key={index} className={cn("flex items-start gap-2", step.ok ? "text-fg" : "text-down")}>
          {step.ok ? (
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-up" aria-hidden="true" />
          ) : (
            <XCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          )}
          <span className="break-all">{step.text}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Settings → Data storage: where config backups and the audit log are kept (Local only, Local +
 * Remote, or Remote, each on a storage of its choice), and the storage itself (SFTP, SCP, rsync, S3, Azure Blob or a Windows share). Pro and
 * Enterprise; the retention periods below it are free.
 */
type Kind = "backups" | "audit";
type Choice = { mode: StorageMode; placeId: string | null };
const KIND_LABEL: Record<Kind, string> = { backups: "Config Backups", audit: "Audit log" };
const MODE_LABEL = Object.fromEntries(STORAGE_MODES.map((mode) => [mode.id, mode.name])) as Record<
  StorageMode,
  string
>;

/** What the page says now, as choices (before any change is made). */
const choicesOf = (page: StoragePage): Record<Kind, Choice> => ({
  backups: { mode: page.backups, placeId: page.backupsPlace },
  audit: { mode: page.audit, placeId: page.auditPlace },
});

/** A storage's name for lists: its own name, or where it is. */
const nameOf = (place: StoragePlaceView) => place.target.label || describePlace(place.target);

export function StoragePanel({ onChange }: { onChange?: (page: StoragePage) => void }) {
  const [page, setPage] = useState<StoragePage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Choices made but not saved yet: nothing changes until Save.
  const [draft, setDraft] = useState<Record<Kind, Choice> | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  // "Stop moving back" asks once before giving up on what's still on storage.
  const [skipping, setSkipping] = useState<Kind | null>(null);
  // The storage being added (null) or changed (its id); undefined: the form is closed.
  const [editing, setEditing] = useState<string | null | undefined>(undefined);
  const [removing, setRemoving] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  const adopt = (next: StoragePage) => {
    setPage(next);
    onChange?.(next);
  };
  const load = () =>
    getStorage()
      .then((next) => {
        adopt(next);
        // The first visit with nothing saved opens the form to add one.
        setEditing((current) =>
          current === undefined && next.places.length === 0 && next.licensed ? null : current,
        );
      })
      .catch((err: unknown) => setError(message(err, "Could not load the storage settings.")));

  useEffect(() => {
    void load();
    // Sending runs on its own: show its progress while the page is open.
    const timer = setInterval(() => void load(), 15_000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once and on the timer
  }, []);

  if (!page)
    return error ? (
      <p className="text-sm text-down">{error}</p>
    ) : (
      <p className="text-sm text-muted">Loading…</p>
    );

  const saved = choicesOf(page);
  const shown = draft ?? saved;
  const usable = page.places.filter((place) => place.verified);
  // A kind whose data lives only on its storage, or is being brought back, can't change storage yet.
  const pinned = (what: Kind) => page[what] === "remote" || page.bringingBack[what];
  const placeOf = (id: string | null) => page.places.find((place) => place.id === id) ?? null;
  const changed = (what: Kind) =>
    shown[what].mode !== saved[what].mode ||
    (shown[what].mode !== "local" && shown[what].placeId !== saved[what].placeId);
  const problem = (what: Kind): string | null => {
    const choice = shown[what];
    if (choice.mode === "local") return null;
    if (!page.licensed) return "Keeping data on storage needs PortBee Pro or Enterprise.";
    if (!page.places.length) return "Add a storage above first.";
    if (!choice.placeId) return "Choose the storage to keep it on.";
    if (!placeOf(choice.placeId)?.verified) return "That storage hasn't passed its test yet.";
    return null;
  };
  const pending = (["backups", "audit"] as const).filter(changed);
  const canSave = pending.length > 0 && pending.every((what) => !problem(what));

  function choose(what: Kind, mode: StorageMode) {
    const current = shown[what];
    // The storage already used stays; otherwise the only one that works is picked for you.
    const placeId = current.placeId ?? (usable.length === 1 ? usable[0].id : null);
    setDraft({ ...shown, [what]: { mode, placeId } });
    setNotice(null);
    setError(null);
  }
  function pick(what: Kind, placeId: string | null) {
    setDraft({ ...shown, [what]: { ...shown[what], placeId } });
    setNotice(null);
  }

  /** In words, what saving does to one kind (for the confirmation). */
  function describeChange(what: Kind): string {
    const to = shown[what];
    const from = saved[what];
    const place = to.mode !== "local" ? nameOf(placeOf(to.placeId)!) : null;
    const name = KIND_LABEL[what];
    if (to.mode === "remote")
      return `${name}: moved to ${place}. Sent there, then removed from this server once it has them, and read from there when you browse.`;
    if (from.mode === "remote")
      return `${name}: copied back to this server${to.mode === "both" ? `, and copied to ${place} from then on` : ""}. The copies on ${nameOf(placeOf(from.placeId)!)} stay there.`;
    if (to.mode === "both") return `${name}: kept on this server, with a copy sent to ${place}.`;
    return `${name}: kept on this server only. Nothing more is sent; what is on ${nameOf(placeOf(from.placeId)!)} stays there.`;
  }

  async function save() {
    setBusy("save");
    setError(null);
    try {
      for (const what of pending) {
        const choice = shown[what];
        await setStorageMode({
          data: {
            what,
            mode: choice.mode,
            placeId: choice.mode === "local" ? null : choice.placeId,
          },
        });
      }
      await load();
      setDraft(null);
      const moving = pending.some(
        (what) => shown[what].mode === "remote" && saved[what].mode !== "remote",
      );
      const bringing = pending.some(
        (what) => saved[what].mode === "remote" && shown[what].mode !== "remote",
      );
      setNotice(
        moving
          ? "Saved. What is on this server is being moved to the storage now."
          : bringing
            ? "Saved. The data on the storage is being copied back to this server now."
            : "Saved.",
      );
    } catch (err) {
      setError(message(err, "Could not save where it is kept. Try again."));
      await load();
    } finally {
      setBusy(null);
      setConfirming(false);
    }
  }

  async function skip(what: Kind) {
    setBusy(`skip-${what}`);
    setError(null);
    try {
      await skipBringingBack({ data: { what } });
      await load();
      setNotice(
        `Stopped bringing the ${what === "backups" ? "backups" : "audit log"} back. You can change or remove the storage now.`,
      );
    } catch (err) {
      setError(message(err, "Could not stop moving it back. Try again."));
    } finally {
      setBusy(null);
      setSkipping(null);
    }
  }

  async function syncNow() {
    setBusy("sync");
    setError(null);
    try {
      await syncStorageNow();
      await load();
    } catch (err) {
      setError(
        message(err, "Could not send to the storage now. Check it is reachable, then try again."),
      );
    } finally {
      setBusy(null);
    }
  }

  async function remove(id: string) {
    setBusy(`remove-${id}`);
    setListError(null);
    try {
      adopt({ ...page!, ...(await removeStorageSettings({ data: { placeId: id } })) });
      if (editing === id) setEditing(undefined);
    } catch (err) {
      setListError(message(err, "Could not remove the storage. Try again."));
    } finally {
      setBusy(null);
      setRemoving(null);
    }
  }

  const sync = page.sync;
  const anyOn =
    page.backups !== "local" ||
    page.audit !== "local" ||
    page.bringingBack.backups ||
    page.bringingBack.audit;
  const usersOf = (id: string) =>
    (["backups", "audit"] as const).filter(
      (what) =>
        (what === "backups" ? page.backupsPlace : page.auditPlace) === id &&
        (page[what] !== "local" || page.bringingBack[what]),
    );

  return (
    <div className="flex flex-col gap-5">
      {page.licensed || page.places.length ? (
        <Panel
          title={
            <span className="flex items-center gap-2">
              <CloudUpload className="size-4 text-accent" aria-hidden="true" />
              Storages
              <span className="text-xs font-normal text-muted">{page.places.length}</span>
            </span>
          }
          actions={
            page.licensed && editing !== null ? (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setEditing(null)}
                disabled={busy !== null}
              >
                <Plus aria-hidden="true" />
                Add storage
              </Button>
            ) : null
          }
          bodyClassName="p-0"
        >
          {page.places.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted">
              None yet. Add one: another server (SFTP, SCP, rsync), an S3 bucket, an Azure Blob
              container or a Windows share.
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {page.places.map((place) => {
                const users = usersOf(place.id);
                return (
                  <li
                    key={place.id}
                    className={cn(
                      "flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3",
                      editing === place.id && "bg-accent-soft/40",
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-fg">
                        {nameOf(place)}
                        <span
                          className={cn(
                            "text-xs font-normal",
                            place.verified ? "text-up" : "text-down",
                          )}
                        >
                          {place.verified ? "test passed" : "test failing"}
                        </span>
                      </span>
                      <span className="block break-all text-xs text-muted">
                        {STORAGE_KINDS.find((item) => item.id === place.target.kind)?.name} ·{" "}
                        {describePlace(place.target)}
                      </span>
                      <span className="mt-1 flex flex-wrap gap-1.5">
                        {users.length ? (
                          users.map((what) => (
                            <span
                              key={what}
                              className="rounded bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-fg"
                            >
                              {KIND_LABEL[what]} ·{" "}
                              {page.bringingBack[what] && page[what] === "local"
                                ? "bringing back"
                                : MODE_LABEL[page[what]]}
                            </span>
                          ))
                        ) : (
                          <span className="text-[11px] text-faint">Not used</span>
                        )}
                      </span>
                    </span>
                    <span className="flex gap-1">
                      {removing === place.id ? (
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs text-fg">
                            Remove {nameOf(place)}? Nothing on it is deleted.
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() => void remove(place.id)}
                            disabled={busy !== null}
                          >
                            {busy === `remove-${place.id}` ? "Removing…" : "Remove"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setRemoving(null)}
                          >
                            Cancel
                          </Button>
                        </span>
                      ) : (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setEditing(editing === place.id ? undefined : place.id)}
                            disabled={busy !== null}
                          >
                            <Pencil aria-hidden="true" />
                            {editing === place.id ? "Close" : "Edit"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setRemoving(place.id)}
                            disabled={busy !== null || users.length > 0}
                            title={
                              users.length
                                ? "In use: choose Local only, or another storage, for it first"
                                : "Remove this storage"
                            }
                          >
                            <Trash2 aria-hidden="true" />
                            Remove
                          </Button>
                        </>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {listError ? (
            <p className="m-4 rounded-md bg-down/10 px-3 py-2 text-sm text-down">{listError}</p>
          ) : null}
        </Panel>
      ) : null}

      {editing !== undefined ? (
        <TargetForm
          key={editing ?? "new"}
          page={page}
          place={editing ? (placeOf(editing) ?? null) : null}
          locked={!page.licensed}
          onSaved={(next, id) => {
            adopt({ ...page, ...next });
            setEditing(id);
          }}
          onClose={() => setEditing(undefined)}
        />
      ) : null}

      <Panel
        title={
          <span className="flex items-center gap-2">
            <HardDrive className="size-4 text-accent" aria-hidden="true" />
            Where it's kept
          </span>
        }
        actions={
          anyOn ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => void syncNow()}
              disabled={busy !== null}
            >
              <RefreshCw className={cn(busy === "sync" && "animate-spin")} aria-hidden="true" />
              {busy === "sync" ? "Sending…" : "Sync now"}
            </Button>
          ) : null
        }
      >
        {page.licensed && !anyOn && page.places.length === 0 && !draft ? (
          <p className="text-sm text-muted">
            Everything is kept on this server only. Add a storage above to keep config backups or
            the audit log somewhere else as well, or instead.
          </p>
        ) : !page.licensed && !anyOn ? (
          <LockedNote feature={FEATURES.storage}>
            Keep config backups and the audit log on another server or in cloud storage (SFTP, SCP,
            rsync, S3, Azure Blob or a Windows share), as well as or instead of this server.
          </LockedNote>
        ) : (
          <div className="flex flex-col gap-5">
            {!page.licensed ? (
              <p className="rounded-md border border-idle/30 bg-idle/10 px-3 py-2 text-xs leading-relaxed text-idle">
                The license no longer includes storage. Nothing new is sent there; what is there
                stays readable. Choose Local only to bring it home, or renew.
              </p>
            ) : null}
            {(["backups", "audit"] as const).map((what) => {
              const choice = shown[what];
              const why = changed(what) ? problem(what) : null;
              return (
                <fieldset key={what} className="flex flex-col gap-2">
                  <legend className="mb-2 flex items-center gap-2 text-sm font-semibold text-fg">
                    {KIND_LABEL[what]}
                    {changed(what) ? (
                      <span className="rounded bg-idle/15 px-1.5 py-0.5 text-[11px] font-medium text-idle">
                        Not saved
                      </span>
                    ) : null}
                  </legend>
                  <div className="grid gap-2 md:grid-cols-3">
                    {STORAGE_MODES.map((mode) => {
                      const current = choice.mode === mode.id;
                      const allowed = mode.id === "local" || page.licensed;
                      return (
                        <label
                          key={mode.id}
                          className={cn(
                            "flex cursor-pointer flex-col gap-1 rounded-md border px-3 py-2.5 text-sm transition-colors",
                            current
                              ? "border-accent bg-accent-soft/60"
                              : "border-border hover:border-border-strong",
                            !allowed && "cursor-not-allowed opacity-50",
                          )}
                        >
                          <span className="flex items-center gap-2 font-medium text-fg">
                            <input
                              type="radio"
                              name={`mode-${what}`}
                              checked={current}
                              disabled={!allowed || busy !== null}
                              onChange={() => choose(what, mode.id)}
                            />
                            {mode.name}
                          </span>
                          <span className="text-xs leading-relaxed text-muted">{mode.detail}</span>
                        </label>
                      );
                    })}
                  </div>
                  {choice.mode !== "local" ? (
                    page.places.length ? (
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <label htmlFor={`place-${what}`} className="text-muted">
                          On storage
                        </label>
                        <select
                          id={`place-${what}`}
                          value={choice.placeId ?? ""}
                          disabled={busy !== null || pinned(what)}
                          onChange={(event) => pick(what, event.target.value || null)}
                          className={cn(selectClass, "w-auto min-w-64")}
                        >
                          {choice.placeId ? null : <option value="">Choose a storage…</option>}
                          {page.places.map((place) => (
                            <option key={place.id} value={place.id} disabled={!place.verified}>
                              {nameOf(place)}
                              {place.target.label ? ` (${describePlace(place.target)})` : ""}
                              {place.verified ? "" : " · test failing"}
                            </option>
                          ))}
                        </select>
                        {pinned(what) ? (
                          <span className="text-xs text-muted">
                            {page[what] === "remote"
                              ? "Its data is only there: choose Local only first (that brings it back) to use another storage."
                              : "Being brought back from it first."}
                          </span>
                        ) : null}
                      </div>
                    ) : (
                      <p className="text-xs text-idle">
                        No storage added yet. Add one under Storages above, then choose it here.
                      </p>
                    )
                  ) : null}
                  {why ? <p className="text-xs text-idle">{why}</p> : null}
                  {page.bringingBack[what] ? (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
                      <span className="text-idle">
                        Bringing the {what === "backups" ? "backups" : "audit log"} back from
                        storage…
                      </span>
                      {skipping === what ? (
                        <span className="flex flex-wrap items-center gap-2 rounded-md border border-down/30 bg-down/10 px-2 py-1 text-down">
                          Stop? Anything not copied here yet stays on the storage, or is lost if the
                          storage is gone.
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={busy !== null}
                            onClick={() => void skip(what)}
                          >
                            {busy === `skip-${what}` ? "Stopping…" : "Stop and skip"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setSkipping(null)}
                          >
                            Keep waiting
                          </Button>
                        </span>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={busy !== null}
                          onClick={() => setSkipping(what)}
                        >
                          Stop moving back
                        </Button>
                      )}
                    </div>
                  ) : null}
                </fieldset>
              );
            })}

            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
              <Button
                type="button"
                disabled={!canSave || busy !== null}
                onClick={() => {
                  // Moving data in or out of Remote, or to another storage, asks once more.
                  const big = pending.some(
                    (what) => shown[what].mode === "remote" || saved[what].mode === "remote",
                  );
                  if (big) setConfirming(true);
                  else void save();
                }}
              >
                {busy === "save" ? "Saving…" : "Save changes"}
              </Button>
              {draft && pending.length ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy !== null}
                  onClick={() => setDraft(null)}
                >
                  Cancel
                </Button>
              ) : null}
              <span className="text-xs text-muted">
                {pending.length
                  ? "Nothing changes until you save."
                  : "Choose where each is kept, then save."}
              </span>
            </div>

            {anyOn ? (
              <div
                className={cn(
                  "rounded-md border px-3 py-2 text-xs leading-relaxed",
                  sync.lastOk === false
                    ? "border-down/30 bg-down/10 text-down"
                    : "border-border bg-raised/60 text-muted",
                )}
              >
                <p>
                  <CloudUpload className="mr-1 inline size-3.5 align-[-2px]" aria-hidden="true" />
                  Last sent {when(sync.lastAt)}
                  {sync.lastOk
                    ? `: ${sync.sentBackups} backup ${sync.sentBackups === 1 ? "version" : "versions"}, ${sync.sentAudit} audit ${sync.sentAudit === 1 ? "entry" : "entries"}.`
                    : "."}{" "}
                  {sync.pendingBackups || sync.pendingAudit
                    ? `Waiting here to be sent: ${sync.pendingBackups} backup ${sync.pendingBackups === 1 ? "version" : "versions"}, ${sync.pendingAudit} audit ${sync.pendingAudit === 1 ? "entry" : "entries"}.`
                    : "Nothing is waiting."}{" "}
                  It sends every 2 minutes, and a few seconds after each backup.
                </p>
                {sync.lastError ? <p className="mt-1 font-medium">{sync.lastError}</p> : null}
                {page.readError && (page.backups === "remote" || page.audit === "remote") ? (
                  <p className="mt-1 font-medium text-down">Reading storage: {page.readError}</p>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
        {error ? (
          <p className="mt-3 rounded-md bg-down/10 px-3 py-2 text-sm text-down">{error}</p>
        ) : null}
        {notice ? (
          <p className="mt-3 rounded-md bg-up/10 px-3 py-2 text-sm text-up">{notice}</p>
        ) : null}
      </Panel>

      {confirming ? (
        <Modal label="Save where it's kept?" onClose={() => setConfirming(false)}>
          <Panel
            title={<span className="text-base">Save these changes?</span>}
            className="border-accent shadow-2xl"
          >
            <div className="flex flex-col gap-3 text-sm text-fg">
              <ul className="flex list-disc flex-col gap-2 pl-5">
                {pending.map((what) => (
                  <li key={what}>{describeChange(what)}</li>
                ))}
              </ul>
              {pending.some((what) => shown[what].mode === "remote") ? (
                <p className="text-muted">
                  If the storage can't be reached, what is only there can't be seen until it is
                  back; new data waits here meanwhile and nothing is lost.
                </p>
              ) : null}
              {pending.some(
                (what) => saved[what].mode === "remote" && shown[what].mode !== "remote",
              ) ? (
                <p className="text-muted">
                  Copying back can take a while for a lot of data; it continues in the background.
                  Until it is done, that data's storage can't be changed.
                </p>
              ) : null}
              <div className="flex justify-end gap-2 border-t border-border pt-3">
                <Button type="button" variant="secondary" onClick={() => setConfirming(false)}>
                  Cancel
                </Button>
                <Button type="button" onClick={() => void save()} disabled={busy !== null}>
                  {busy === "save" ? "Saving…" : "Save changes"}
                </Button>
              </div>
            </div>
          </Panel>
        </Modal>
      ) : null}
    </div>
  );
}

const SECRET_LABEL: Record<SecretName, string> = {
  password: "Password",
  privateKey: "Private key",
  passphrase: "Key passphrase",
  secretAccessKey: "Secret access key",
  accountKey: "Account key",
  sasToken: "SAS token",
  sharePassword: "Password",
};

/** The storage itself: its kind, where it is, how to sign in. Test, then Save (which tests again). */
function TargetForm({
  page,
  place,
  onSaved,
  onClose,
  locked,
}: {
  page: StoragePage;
  /** The storage being changed; null: a new one. */
  place: StoragePlaceView | null;
  onSaved: (view: StorageView, placeId: string) => void;
  onClose: () => void;
  locked: boolean;
}) {
  const [form, setForm] = useState<StorageTarget>(place?.target ?? DEFAULT_TARGET);
  const [secrets, setSecrets] = useState<Partial<Record<SecretName, string>>>({});
  const [amazon, setAmazon] = useState(!(place?.target.endpoint ?? ""));
  const [steps, setSteps] = useState<StorageStep[] | null>(null);
  const [hostKey, setHostKey] = useState<string | null>(null);
  const [busy, setBusy] = useState<"test" | "save" | null>(null);
  const set = <K extends keyof StorageTarget>(key: K, value: StorageTarget[K]) =>
    setForm({ ...form, [key]: value });
  /** rsync through its service (873) or over SSH (22): the usual port goes with it. */
  const throughRsync = (kind: "rsync" | "rsyncd") => {
    const port =
      kind === "rsyncd" && form.port === 22
        ? 873
        : kind === "rsync" && form.port === 873
          ? 22
          : form.port;
    setForm({ ...form, kind, port });
    setSteps(null);
    setHostKey(null);
  };
  /** Typing 22 or 873 for rsync picks SSH or the rsync service; other ports keep the choice. */
  const portChanged = (port: number) => {
    if (isRsync(form.kind) && port === 22 && form.kind !== "rsync")
      return setForm({ ...form, kind: "rsync", port });
    if (isRsync(form.kind) && port === 873 && form.kind !== "rsyncd")
      return setForm({ ...form, kind: "rsyncd", port });
    set("port", port);
  };
  const ssh = form.kind === "sftp" || form.kind === "scp" || form.kind === "rsync";
  const saved = (name: SecretName) => place?.target.kind === form.kind && place.secrets[name];

  const secretInput = (name: SecretName, multiline = false, hint?: string) => (
    <Field
      label={SECRET_LABEL[name]}
      hint={
        hint ??
        (saved(name) ? "Saved, leave empty to keep it." : "Stored encrypted on the PortBee server.")
      }
    >
      {multiline ? (
        <Textarea
          value={secrets[name] ?? ""}
          onChange={(event) => setSecrets({ ...secrets, [name]: event.target.value })}
          rows={4}
          spellCheck={false}
          className="font-mono text-xs"
          placeholder={
            saved(name) ? "Saved, leave empty to keep it." : "-----BEGIN OPENSSH PRIVATE KEY-----"
          }
        />
      ) : (
        <Input
          type="password"
          value={secrets[name] ?? ""}
          onChange={(event) => setSecrets({ ...secrets, [name]: event.target.value })}
          autoComplete="new-password"
          placeholder={saved(name) ? "Saved, leave empty to keep it." : undefined}
        />
      )}
    </Field>
  );

  const input = (): StorageTarget => ({
    ...form,
    endpoint: form.kind === "s3" && amazon ? "" : form.endpoint,
    hostKey: place?.target.hostKey ?? null,
  });
  const sentSecrets = () =>
    Object.fromEntries(Object.entries(secrets).map(([name, value]) => [name, value ?? ""]));

  async function test() {
    setBusy("test");
    setSteps(null);
    try {
      const result = await testStorageSettings({
        data: { target: input(), secrets: sentSecrets(), placeId: place?.id ?? null },
      });
      setSteps(result.steps);
      setHostKey(result.hostKey);
    } catch (err) {
      setSteps([{ ok: false, text: message(err, "The test failed.") }]);
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    setBusy("save");
    try {
      const result = await saveStorageSettings({
        data: { target: input(), secrets: sentSecrets(), hostKey, placeId: place?.id ?? null },
      });
      const now = result.view.places.find((item) => item.id === result.placeId);
      setSteps([
        ...result.steps,
        ...(now?.verified
          ? [{ ok: true, text: "Saved. It can be chosen below, under Where it's kept." }]
          : []),
      ]);
      setSecrets({});
      onSaved(result.view, result.placeId);
    } catch (err) {
      setSteps([
        {
          ok: false,
          text: message(err, "Could not save the storage. Check its details, then try again."),
        },
      ]);
    } finally {
      setBusy(null);
    }
  }

  const kind = STORAGE_KINDS.find((item) => item.id === form.kind)!;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
      <Panel
        title={
          <span className="flex items-center gap-2">
            <CloudUpload className="size-4 text-accent" aria-hidden="true" />
            {place ? `Edit ${nameOf(place)}` : "Add a storage"}
            {place ? (
              <span className={cn("text-xs font-normal", place.verified ? "text-up" : "text-down")}>
                {place.verified ? "· test passed" : "· test failing"}
              </span>
            ) : null}
          </span>
        }
        actions={
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={onClose}
            title="Close without saving"
          >
            <X aria-hidden="true" />
            Close
          </Button>
        }
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div
            className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5"
            role="radiogroup"
            aria-label="Kind of storage"
          >
            {/* rsync is one choice here; how it connects (service or SSH) is picked inside it. */}
            {STORAGE_KINDS.filter((item) => item.id !== "rsyncd").map((item) => {
              const checked = form.kind === item.id || (item.id === "rsync" && isRsync(form.kind));
              return (
                <label
                  key={item.id}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm",
                    checked
                      ? "border-accent bg-accent-soft/60 font-medium text-fg"
                      : "border-border text-muted hover:border-border-strong hover:text-fg",
                  )}
                >
                  <input
                    type="radio"
                    name="storage-kind"
                    checked={checked}
                    onChange={() => {
                      // rsync starts on its service (port 873); SSH kinds on 22.
                      const kind = item.id === "rsync" ? "rsyncd" : item.id;
                      const port =
                        kind === "rsyncd" && form.port === 22
                          ? 873
                          : kind !== "rsyncd" && form.port === 873
                            ? 22
                            : form.port;
                      setForm({ ...form, kind, port });
                      setSteps(null);
                      setHostKey(null);
                    }}
                  />
                  {item.name}
                </label>
              );
            })}
          </div>
          <p className="text-xs text-muted">{kind.detail}</p>

          {isRsync(form.kind) ? (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1.5 text-[13px] font-medium text-fg">Connect through</legend>
              {(
                [
                  [
                    "rsyncd",
                    "Its rsync service (a module)",
                    "A NAS (Synology, QNAP…) or a server running rsyncd. Usually port 873. Not encrypted: use it on a trusted network.",
                  ],
                  [
                    "rsync",
                    "SSH (a folder path)",
                    "Any server you can SSH into that has rsync. Usually port 22. Encrypted, with the same sign-in as SFTP.",
                  ],
                ] as const
              ).map(([id, name, detail]) => (
                <label
                  key={id}
                  className={cn(
                    "flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2 text-sm",
                    form.kind === id
                      ? "border-accent bg-accent-soft/60 text-fg"
                      : "border-border text-muted hover:border-border-strong",
                  )}
                >
                  <input
                    type="radio"
                    name="rsync-through"
                    className="mt-1"
                    checked={form.kind === id}
                    onChange={() => throughRsync(id)}
                  />
                  <span>
                    <span className="font-medium">{name}</span>
                    <span className="block text-xs text-muted">{detail}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          ) : null}

          <div className="grid gap-4 md:grid-cols-2">
            <Field
              label="Name (optional)"
              hint="Like “NAS in the server room”."
              className="md:col-span-2"
            >
              <Input
                value={form.label}
                onChange={(event) => set("label", event.target.value)}
                maxLength={60}
              />
            </Field>

            {ssh ? (
              <>
                <Field label="Server" hint="Name or address.">
                  <Input
                    value={form.host}
                    onChange={(event) => set("host", event.target.value)}
                    spellCheck={false}
                    className="font-mono"
                    placeholder="nas.corp.local"
                  />
                </Field>
                <Field
                  label="Port"
                  hint={
                    form.kind === "rsync"
                      ? "22 for SSH. 873 switches to the rsync service."
                      : undefined
                  }
                >
                  <Input
                    type="number"
                    value={form.port}
                    onChange={(event) => portChanged(Number(event.target.value) || 22)}
                    min={1}
                    max={65535}
                  />
                </Field>
                <Field label="Username">
                  <Input
                    value={form.username}
                    onChange={(event) => set("username", event.target.value)}
                    spellCheck={false}
                    autoComplete="off"
                  />
                </Field>
                <Field label="Sign in with">
                  <select
                    value={form.auth}
                    onChange={(event) => set("auth", event.target.value as StorageTarget["auth"])}
                    className={selectClass}
                  >
                    <option value="password">Password</option>
                    <option value="key">Private key</option>
                  </select>
                </Field>
                {form.auth === "password" ? (
                  secretInput("password")
                ) : (
                  <>
                    <div className="md:col-span-2">{secretInput("privateKey", true)}</div>
                    {secretInput("passphrase", false, "Only if the key has one.")}
                  </>
                )}
                <Field
                  label="Folder"
                  hint={
                    form.kind === "rsync"
                      ? "A full path on the server. Made if it doesn't exist (its parent folder must exist)."
                      : "A full path on the server. Made if it doesn't exist."
                  }
                  className="md:col-span-2"
                >
                  <Input
                    value={form.folder}
                    onChange={(event) => set("folder", event.target.value)}
                    spellCheck={false}
                    className="font-mono"
                  />
                </Field>
              </>
            ) : null}

            {form.kind === "rsyncd" ? (
              <>
                <Field label="Server" hint="Name or address.">
                  <Input
                    value={form.host}
                    onChange={(event) => set("host", event.target.value)}
                    spellCheck={false}
                    className="font-mono"
                    placeholder="nas.corp.local"
                  />
                </Field>
                <Field label="Port" hint="873 for the rsync service. 22 switches to SSH.">
                  <Input
                    type="number"
                    value={form.port}
                    onChange={(event) => portChanged(Number(event.target.value) || 873)}
                    min={1}
                    max={65535}
                  />
                </Field>
                <Field
                  label="Module"
                  hint="The rsync module (on a NAS: the shared folder made for rsync)."
                >
                  <Input
                    value={form.rsyncModule}
                    onChange={(event) => set("rsyncModule", event.target.value)}
                    spellCheck={false}
                    className="font-mono"
                    placeholder="backups"
                  />
                </Field>
                <Field
                  label="Folder in the module"
                  hint="Like portbee/. Empty for the module's top. Made if it doesn't exist."
                >
                  <Input
                    value={form.prefix}
                    onChange={(event) => set("prefix", event.target.value)}
                    spellCheck={false}
                    className="font-mono"
                  />
                </Field>
                <Field label="Username" hint="The module's rsync user.">
                  <Input
                    value={form.username}
                    onChange={(event) => set("username", event.target.value)}
                    spellCheck={false}
                    autoComplete="off"
                  />
                </Field>
                {secretInput("password")}
              </>
            ) : null}

            {form.kind === "s3" ? (
              <>
                <Field label="Service" className="md:col-span-2">
                  <select
                    value={amazon ? "amazon" : "other"}
                    onChange={(event) => setAmazon(event.target.value === "amazon")}
                    className={selectClass}
                  >
                    <option value="amazon">Amazon S3</option>
                    <option value="other">
                      S3-compatible (MinIO, Wasabi, Backblaze B2, Cloudflare R2, Ceph…)
                    </option>
                  </select>
                </Field>
                {!amazon ? (
                  <Field
                    label="Address"
                    hint="The service's S3 address, e.g. https://minio.corp.local:9000 or https://s3.eu-central-1.wasabisys.com"
                    className="md:col-span-2"
                  >
                    <Input
                      value={form.endpoint}
                      onChange={(event) => set("endpoint", event.target.value)}
                      spellCheck={false}
                      className="font-mono"
                    />
                  </Field>
                ) : null}
                <Field label="Bucket">
                  <Input
                    value={form.bucket}
                    onChange={(event) => set("bucket", event.target.value)}
                    spellCheck={false}
                    className="font-mono"
                  />
                </Field>
                <Field
                  label="Region"
                  hint={
                    amazon
                      ? "Where the bucket is, e.g. eu-west-1."
                      : "us-east-1 unless the service says otherwise."
                  }
                >
                  <Input
                    value={form.region}
                    onChange={(event) => set("region", event.target.value)}
                    spellCheck={false}
                    className="font-mono"
                  />
                </Field>
                <Field label="Folder in the bucket" hint="Empty for the top of the bucket.">
                  <Input
                    value={form.prefix}
                    onChange={(event) => set("prefix", event.target.value)}
                    spellCheck={false}
                    className="font-mono"
                  />
                </Field>
                <Field label="Access key ID">
                  <Input
                    value={form.accessKeyId}
                    onChange={(event) => set("accessKeyId", event.target.value)}
                    spellCheck={false}
                    autoComplete="off"
                    className="font-mono"
                  />
                </Field>
                {secretInput("secretAccessKey")}
                {amazon ? (
                  <label className="flex items-center gap-2 self-end text-sm text-fg">
                    <input
                      type="checkbox"
                      checked={form.pathStyle}
                      onChange={(event) => set("pathStyle", event.target.checked)}
                      className="size-4"
                    />
                    Path-style addresses (only for bucket names with dots)
                  </label>
                ) : null}
              </>
            ) : null}

            {form.kind === "azure" ? (
              <>
                <Field label="Storage account" hint="The name only, e.g. corpbackups.">
                  <Input
                    value={form.account}
                    onChange={(event) => set("account", event.target.value)}
                    spellCheck={false}
                    className="font-mono"
                  />
                </Field>
                <Field label="Container">
                  <Input
                    value={form.container}
                    onChange={(event) => set("container", event.target.value)}
                    spellCheck={false}
                    className="font-mono"
                  />
                </Field>
                <Field label="Folder in the container" hint="Empty for the top of the container.">
                  <Input
                    value={form.prefix}
                    onChange={(event) => set("prefix", event.target.value)}
                    spellCheck={false}
                    className="font-mono"
                  />
                </Field>
                <Field label="Sign in with">
                  <select
                    value={form.azureAuth}
                    onChange={(event) =>
                      set("azureAuth", event.target.value as StorageTarget["azureAuth"])
                    }
                    className={selectClass}
                  >
                    <option value="key">Account key</option>
                    <option value="sas">SAS token</option>
                  </select>
                </Field>
                {form.azureAuth === "key"
                  ? secretInput(
                      "accountKey",
                      false,
                      saved("accountKey")
                        ? "Saved, leave empty to keep it."
                        : "Storage account → Access keys → key1 or key2.",
                    )
                  : secretInput(
                      "sasToken",
                      false,
                      saved("sasToken")
                        ? "Saved, leave empty to keep it."
                        : "Needs read, write, delete and list on the container.",
                    )}
                <Field
                  label="Blob address (optional)"
                  hint="Only for Azure Government/China or the Azurite emulator."
                  className="md:col-span-2"
                >
                  <Input
                    value={form.azureEndpoint}
                    onChange={(event) => set("azureEndpoint", event.target.value)}
                    spellCheck={false}
                    className="font-mono"
                    placeholder={`https://${form.account || "<account>"}.blob.core.windows.net`}
                  />
                </Field>
              </>
            ) : null}

            {form.kind === "smb" ? (
              page.windows ? (
                <>
                  <Field
                    label="Share folder"
                    hint="A UNC path, like \\\\fileserver\\backups\\portbee."
                    className="md:col-span-2"
                  >
                    <Input
                      value={form.sharePath}
                      onChange={(event) => set("sharePath", event.target.value)}
                      spellCheck={false}
                      className="font-mono"
                      placeholder="\\\\fileserver\\backups\\portbee"
                    />
                  </Field>
                  <Field
                    label="Account (optional)"
                    hint="DOMAIN\user. Empty: the account PortBee runs as."
                  >
                    <Input
                      value={form.shareUser}
                      onChange={(event) => set("shareUser", event.target.value)}
                      spellCheck={false}
                      autoComplete="off"
                    />
                  </Field>
                  {secretInput("sharePassword")}
                </>
              ) : (
                <ShareFields form={form} set={set} setForm={setForm} secretInput={secretInput} />
              )
            ) : null}
          </div>

          {ssh && hostKey ? (
            <p className="rounded-md border border-border bg-raised/60 px-3 py-2 text-xs text-muted">
              Saving trusts this server key:{" "}
              <span className="break-all font-mono text-fg">{hostKey}</span>. A server showing a
              different key later is refused.
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => void test()}
              disabled={busy !== null || locked}
            >
              <PlugZap aria-hidden="true" />
              {busy === "test" ? "Testing…" : "Test connection"}
            </Button>
            <Button
              type="submit"
              disabled={
                busy !== null ||
                locked ||
                (ssh &&
                  !hostKey &&
                  !(
                    place &&
                    place.target.host === form.host &&
                    place.target.port === form.port &&
                    place.target.hostKey
                  ))
              }
            >
              {busy === "save" ? "Saving and testing…" : "Save"}
            </Button>
            {ssh && !hostKey ? (
              <span className="text-xs text-muted">
                Test first, to see and trust the server's key.
              </span>
            ) : null}
          </div>
          {steps ? <Steps steps={steps} /> : null}
        </form>
      </Panel>

      <Panel title="Notes">
        <div className="flex flex-col gap-2 text-xs leading-relaxed text-muted">
          <p>
            Test and Save both write a small file, read it back, list it and delete it:{" "}
            <span className="font-medium text-fg">Remote</span> reads and lists, and retention
            deletes, so the account needs all four.
          </p>
          {form.kind === "sftp" || form.kind === "scp" ? (
            <p>
              A user that can only reach its own folder is best.{" "}
              {form.kind === "scp"
                ? "SCP storage also runs find, rm, mkdir and rmdir, so the account needs a normal shell; on Windows OpenSSH, use SFTP."
                : ""}
            </p>
          ) : null}
          {form.kind === "rsync" ? (
            <p>
              Needs rsync on both this PortBee server and the storage server (on Linux: apt install
              rsync). Nothing else: the sign-in uses PortBee's own SSH, like SFTP, with a password
              or a key, and the server's key is checked and trusted the same way. Test checks each
              part on its own: rsync here, the sign-in, and rsync on the storage server.
            </p>
          ) : null}
          {form.kind === "rsyncd" ? (
            <p>
              Needs rsync on this PortBee server (on Linux: apt install rsync). On the rsync server,
              the module needs read only = no and a user allowed in it (auth users and a secrets
              file; on a Synology or QNAP, turn on the rsync service and give the user rsync
              permission). rsyncd sends files unencrypted: use it on a trusted network, or use rsync
              over SSH.
            </p>
          ) : null}
          {form.kind === "s3" ? (
            <p>
              Give the key read, write, list and delete on the bucket (s3:GetObject, PutObject,
              DeleteObject, ListBucket) and nothing else. With S3 Object Lock on the bucket, entries
              there can't be changed or deleted by anyone, retention included, until their lock
              ends. For a service with a company certificate, start PortBee with NODE_EXTRA_CA_CERTS
              pointing at the CA certificate.
            </p>
          ) : null}
          {form.kind === "azure" ? (
            <p>
              A SAS token limited to this container (read, add, create, write, delete, list) is
              safer than the account key. Immutability policies on the container work like S3 Object
              Lock.
            </p>
          ) : null}
          {form.kind === "smb" ? (
            page.windows ? (
              <p>
                PortBee connects to the share with the account given, or as the account its service
                runs as. That account needs modify rights on the folder.
              </p>
            ) : form.shareHow === "mount" ? (
              <>
                <p>
                  PortBee mounts the share when it first needs it, and again after a restart of this
                  server. That needs{" "}
                  {form.mountType === "nfs" ? "nfs-common (or nfs-utils)" : "cifs-utils"} installed,
                  and PortBee running as root, or allowed to run mount through sudo without a
                  password. Test says plainly if either is missing, with the line to add to
                  /etc/fstab instead.
                </p>
                <p>
                  The password is kept encrypted with the other settings, and handed to mount in a
                  file only root and PortBee can read, deleted right after.
                </p>
              </>
            ) : (
              <p>
                Pick a share found on this server, or type the folder. When the share is set up in
                /etc/fstab but not mounted right now (after a reboot), PortBee mounts it if it can,
                and otherwise refuses to write, so nothing lands on this server's own disk by
                mistake.
              </p>
            )
          ) : null}
        </div>
      </Panel>
    </div>
  );
}

const isRsync = (kind: StorageTarget["kind"]) => kind === "rsync" || kind === "rsyncd";

type Listing = NonNullable<Awaited<ReturnType<typeof findShareMounts>>>;

/**
 * A Windows share (or NFS export) on Linux: either a folder it is already mounted on, picked from
 * what this server has mounted or in /etc/fstab, or the share's details for PortBee to mount it.
 */
function ShareFields({
  form,
  set,
  setForm,
  secretInput,
}: {
  form: StorageTarget;
  set: <K extends keyof StorageTarget>(key: K, value: StorageTarget[K]) => void;
  setForm: (form: StorageTarget) => void;
  secretInput: (name: SecretName, multiline?: boolean, hint?: string) => React.ReactNode;
}) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [looking, setLooking] = useState(false);
  const [lookError, setLookError] = useState<string | null>(null);

  const look = () => {
    setLooking(true);
    setLookError(null);
    findShareMounts()
      .then((next) => setListing(next))
      .catch((err: unknown) => setLookError(message(err, "Could not look for shares.")))
      .finally(() => setLooking(false));
  };
  useEffect(() => {
    look();
  }, []);

  const mounts = listing?.mounts ?? [];
  const isOwner = useMe().role === "owner";
  const cifs = form.mountType === "cifs";
  const how = (next: StorageTarget["shareHow"]) => setForm({ ...form, shareHow: next });

  return (
    <>
      <fieldset className="flex flex-col gap-2 md:col-span-2">
        <legend className="mb-1.5 text-xs font-medium text-muted">
          How PortBee reaches the share
        </legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {(
            [
              [
                "folder",
                "Already mounted on this server",
                "Use a share in /etc/fstab or mounted now.",
              ],
              ["mount", "Let PortBee mount it", "Enter the share's address and account."],
            ] as const
          ).map(([id, name, detail]) => (
            <label
              key={id}
              className={cn(
                "flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2 text-sm",
                form.shareHow === id
                  ? "border-accent bg-accent/10"
                  : "border-border hover:bg-raised",
              )}
            >
              <input
                type="radio"
                name="share-how"
                checked={form.shareHow === id}
                onChange={() => how(id)}
                className="mt-0.5 size-4"
              />
              <span>
                <span className="block font-medium text-fg">{name}</span>
                <span className="block text-xs text-muted">{detail}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {form.shareHow === "folder" ? (
        <>
          <div className="flex flex-col gap-2 md:col-span-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted">Found on this server</span>
              <Button type="button" size="sm" variant="ghost" onClick={look} disabled={looking}>
                <RefreshCw aria-hidden="true" className={cn(looking && "animate-spin")} />
                Look again
              </Button>
            </div>
            {lookError ? <p className="text-sm text-down">{lookError}</p> : null}
            {mounts.length ? (
              <ul className="divide-y divide-border rounded-md border border-border">
                {mounts.map((mount) => {
                  const chosen =
                    form.sharePath === mount.mountPoint ||
                    form.sharePath.startsWith(`${mount.mountPoint}/`);
                  return (
                    <li
                      key={mount.mountPoint}
                      className={cn(
                        "flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm",
                        chosen && "bg-accent/10",
                      )}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block break-all font-mono text-fg">{mount.source}</span>
                        <span className="block text-xs text-muted">
                          on <span className="font-mono">{mount.mountPoint}</span> · {mount.type} ·{" "}
                          {mount.mounted ? (
                            <span className="text-up">mounted</span>
                          ) : (
                            <span className="text-idle">in /etc/fstab, not mounted now</span>
                          )}
                        </span>
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant={chosen ? "secondary" : "ghost"}
                        onClick={() => set("sharePath", `${mount.mountPoint}/portbee`)}
                      >
                        {chosen ? "Chosen" : "Use"}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            ) : listing ? (
              <p className="rounded-md border border-dashed border-border px-3 py-2 text-sm text-muted">
                No network shares {listing.fstab === "read" ? "in /etc/fstab or" : ""} mounted right
                now. Type the folder below, or choose{" "}
                <span className="font-medium text-fg">Let PortBee mount it</span>.
              </p>
            ) : null}
            {isOwner && listing?.fstab === "read" && mounts.some((mount) => mount.inFstab) ? (
              <SyncMounts onDone={look} />
            ) : null}
            {listing?.fstab === "unreadable" ? (
              <p className="text-xs text-idle">
                PortBee (running as {listing.runAs.user}) isn't allowed to read /etc/fstab, so only
                shares mounted right now are listed. Type the folder of yours below, or let PortBee
                mount it.
              </p>
            ) : null}
          </div>
          <Field
            label="Subfolder on the share"
            hint="Where PortBee puts its files on the share: the folder the share is mounted on, followed by a subfolder, e.g. /mnt/backups/portbee. Use sets this for you. Local copies stay in PortBee's own data folder."
            className="md:col-span-2"
          >
            <Input
              value={form.sharePath}
              onChange={(event) => set("sharePath", event.target.value)}
              spellCheck={false}
              className="font-mono"
              placeholder="/mnt/backups/portbee"
            />
          </Field>
        </>
      ) : (
        <>
          <Field label="Type">
            <select
              value={form.mountType}
              onChange={(event) =>
                set("mountType", event.target.value as StorageTarget["mountType"])
              }
              className={selectClass}
            >
              <option value="cifs">Windows / Samba share (SMB, cifs)</option>
              <option value="nfs">NFS export</option>
            </select>
          </Field>
          <Field
            label={cifs ? "Share address" : "Export"}
            hint={cifs ? "//fileserver/backups or \\\\fileserver\\backups" : "nas:/volume1/backups"}
          >
            <Input
              value={form.shareSource}
              onChange={(event) => set("shareSource", event.target.value)}
              spellCheck={false}
              className="font-mono"
              placeholder={cifs ? "//fileserver/backups" : "nas:/volume1/backups"}
            />
          </Field>
          <Field label="Mount it on" hint="A folder on this server, made if it isn't there.">
            <Input
              value={form.mountPoint}
              onChange={(event) => set("mountPoint", event.target.value)}
              spellCheck={false}
              className="font-mono"
              placeholder="/srv/portbee-shares/backups"
            />
          </Field>
          <Field
            label="Subfolder on the share"
            hint="Where PortBee puts its files on the share, e.g. portbee/. Empty for the top of the share."
          >
            <Input
              value={form.prefix}
              onChange={(event) => set("prefix", event.target.value)}
              spellCheck={false}
              className="font-mono"
              placeholder="portbee/"
            />
          </Field>
          {cifs ? (
            <>
              <Field label="Username" hint="user, or DOMAIN\user. Empty: guest.">
                <Input
                  value={form.shareUser}
                  onChange={(event) => set("shareUser", event.target.value)}
                  spellCheck={false}
                  autoComplete="off"
                />
              </Field>
              {secretInput("sharePassword")}
              <Field label="SMB version" hint="Auto works with most servers.">
                <select
                  value={form.smbVersion}
                  onChange={(event) => set("smbVersion", event.target.value)}
                  className={selectClass}
                >
                  <option value="">Auto</option>
                  <option value="3.1.1">3.1.1</option>
                  <option value="3.0">3.0</option>
                  <option value="2.1">2.1</option>
                  <option value="2.0">2.0</option>
                  <option value="1.0">1.0 (old, avoid)</option>
                </select>
              </Field>
            </>
          ) : null}
          <Field
            label="Extra mount options (optional)"
            hint={
              cifs
                ? "Comma-separated, e.g. seal (encrypt) or sec=krb5."
                : "Comma-separated, e.g. nfsvers=4.1."
            }
            className={cifs ? undefined : "md:col-span-2"}
          >
            <Input
              value={form.mountOptions}
              onChange={(event) => set("mountOptions", event.target.value)}
              spellCheck={false}
              className="font-mono"
              placeholder={cifs ? "seal" : "nfsvers=4.1"}
            />
          </Field>
        </>
      )}
    </>
  );
}
