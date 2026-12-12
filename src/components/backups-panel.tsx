import {
  CalendarClock,
  ChevronRight,
  DatabaseBackup,
  FolderSearch,
  KeyRound,
  ListChecks,
  Server,
  Settings2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BackupBrowser } from "@/components/backups/browser";
import { StorageCard } from "@/components/backups/storage-card";
import { EncryptionPanel } from "@/components/backups/encryption-panel";
import { LockedNote } from "@/components/locked-note";
import { JobsPanel } from "@/components/backups/jobs-panel";
import { TargetBar } from "@/components/target-bar";
import { useNavChoice, useNavParams } from "@/lib/nav/context";
import { RunProgress } from "@/components/backups/run-progress";
import { AdvancedSection } from "@/components/advanced-section";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { Status } from "@/components/ui/status";
import { tableHead, tableWrap, td, th, tr } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import {
  backupNow,
  getBackupJobs,
  getBackups,
  runBackupJob,
  setBackupCommands,
  setBackupAtOnce,
  setBackupKeep,
} from "@/lib/backups/functions";
import {
  type BackupDevice,
  type BackupJobsView,
  type BackupSettings,
  type RunResult,
  type RunSnapshot,
  type SwitchStatus,
  type BackupsStorage,
} from "@/lib/backups/types";
import { useBackupRun } from "@/lib/backups/use-backup-run";
import { FEATURES, isLocked } from "@/lib/edition";
import { useLicense } from "@/lib/license/use-license";
import { useSwitchLogin } from "@/lib/macfind/use-login";
import { useInventory } from "@/lib/devices/use-inventory";
import { VENDORS, supports, vendorProfile, type VendorId } from "@/lib/vendors/catalog";
import { useCan } from "@/lib/users/me";
import { cn } from "@/lib/utils";
import { onTabKeys, tabClass, tabRowClass } from "@/components/ui/tabs";
import { friendlyError } from "@/lib/errors";
import { formatDateTime } from "@/lib/dates";

const message = (err: unknown, fallback: string) => friendlyError(err, fallback);

function when(iso: string | null) {
  return formatDateTime(iso);
}

export function BackupsPanel() {
  const canEdit = useCan("backups", "manage");
  const canRun = useCan("backups", "use");
  const { features } = useLicense();
  const scheduleOn = features.includes(FEATURES.scheduledBackups);
  const commandsOn = features.includes(FEATURES.backupCommands);

  const [rows, setRows] = useState<SwitchStatus[]>([]);
  const [settings, setSettings] = useState<BackupSettings | null>(null);
  // Saved backup jobs (Pro), manual and scheduled.
  const [jobs, setJobs] = useState<BackupJobsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Where backups are kept besides this server (Settings → Data storage), for the Backup settings tab.
  const [storage, setStorage] = useState<BackupsStorage | null>(null);
  // Opens a switch in the backup browser below.

  // The devices of the inventory (edited on the Devices page), as Config Backups lists them.
  const [devices, setDevices] = useState<BackupDevice[]>([]);
  const [deviceLimit, setDeviceLimit] = useState<number | null>(null);
  // Devices ticked for "Back up now". Every device is ticked at first, and new ones are ticked too.
  const [selected, setSelected] = useState<string[]>([]);
  const knownIps = useRef<Set<string> | null>(null);
  const adoptDevices = useCallback((next: BackupDevice[]) => {
    setDevices(next);
    const ips = next.map((row) => row.ip);
    const before = knownIps.current;
    setSelected((prev) =>
      before === null
        ? ips
        : [...prev.filter((ip) => ips.includes(ip)), ...ips.filter((ip) => !before.has(ip))],
    );
    knownIps.current = new Set(ips);
  }, []);
  const login = useSwitchLogin();
  // Devices over the license limit are never backed up, even if they were ticked before.
  const selectedRows = devices.filter(
    (row, index) =>
      !isLocked(index, deviceLimit) &&
      supports(row.vendor, "configBackup") &&
      selected.includes(row.ip),
  );
  const selectedCount = selectedRows.length;
  // How many devices Config Backups lists (the vendors it can back up).
  const backupable = devices.filter((row) => supports(row.vendor, "configBackup")).length;
  // The vendors in the list, so the commands shown are the ones that will really run.
  const listVendors = [...new Set(devices.map((row) => row.vendor))];
  const runVendors: VendorId[] = selectedRows.length
    ? [...new Set(selectedRows.map((row) => row.vendor))]
    : listVendors.length
      ? listVendors
      : ["cisco"];

  const reload = useCallback(async () => {
    try {
      const data = await getBackups();
      setRows(data.switches);
      adoptDevices(data.devices);
      setDeviceLimit(data.limit);
      setSettings(data.settings);
      setJobs(await getBackupJobs());
      setStorage(data.storage);
      setError(null);
    } catch (err) {
      setError(message(err, "Could not load backups."));
    }
  }, [adoptDevices]);

  useEffect(() => {
    void reload();
  }, [reload]);
  // The device inventory (edited on the Devices page); a change there reloads the status here.
  const inventory = useInventory(() => void reload());

  // The backup run in progress (or just finished), followed live from the server.
  // Which part of the page is open below the backup bar.
  // Opens on the first tab, Devices.
  // In the address (?tool=backups&tab=jobs), so Back, reloads and links open the same tab.
  const [chosenTab] = useNavChoice<PageTab>("backups", "tab", PAGE_TABS, "status");
  // Backup settings only holds things to change: roles that can't change them don't get the tab.
  const tab: PageTab = chosenTab === "settings" && !canEdit ? "status" : chosenTab;
  const [navParams, navUpdate] = useNavParams("backups");
  /** Changing tab leaves the Browse selection behind; it isn't kept for other tabs. */
  const setTab = (next: PageTab) =>
    navUpdate({ tab: next === "status" ? undefined : next, device: undefined, version: undefined });
  // A note that a backup finished, shown in the corner wherever the page is scrolled.
  const [finished, setFinished] = useState<RunSnapshot | null>(null);
  const runBox = useRef<HTMLDivElement>(null);
  const backup = useBackupRun((done) => {
    void reload();
    setFinished(done);
  });
  const running = backup.running;
  const run = (job: () => Promise<RunSnapshot>) => {
    setError(null);
    void backup.start(job);
  };

  async function backUpSelected() {
    // The bar only offers the backup once devices and a login are chosen; checked again here.
    const chosen = selectedRows.map((row) => row.ip);
    if (!login.ready || chosen.length === 0) return;
    run(() => backupNow({ data: { switches: chosen, ...login.send } }));
  }

  // A new run scrolls into view, so it is never out of sight below the fold.
  const runId = backup.run?.id ?? null;
  useEffect(() => {
    if (runId) runBox.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [runId]);
  // The finished note goes away by itself after a while.
  useEffect(() => {
    if (!finished) return;
    const timer = window.setTimeout(() => setFinished(null), 15000);
    return () => window.clearTimeout(timer);
  }, [finished]);

  const failedDevices = rows.filter((row) => row.lastOk === false).length;
  const tabs: {
    id: PageTab;
    label: string;
    icon: typeof Server;
    count?: number;
    alert?: boolean;
  }[] = [
    {
      id: "status",
      label: "Status",
      icon: ListChecks,
      count: rows.length,
      alert: failedDevices > 0,
    },
    { id: "jobs", label: "Jobs", icon: CalendarClock, count: jobs?.jobs.length },
    { id: "browse", label: "Browse backups", icon: FolderSearch },
    ...(canEdit ? [{ id: "settings" as const, label: "Backup settings", icon: Settings2 }] : []),
  ];

  return (
    <div className="flex flex-col gap-5">
      {canRun ? (
        <TargetBar
          noun={{ one: "device", many: "devices" }}
          view={inventory.view}
          loadError={inventory.error}
          selected={selected}
          onSelect={setSelected}
          chosen={selectedCount}
          total={backupable}
          foldKey="config-backups"
          include={(device) => supports(device.vendor, "configBackup")}
          showVendor
          login={login}
          action={{
            label: `Back up ${selectedCount === 1 ? "1 device" : `${selectedCount} devices`}`,
            busyLabel: "Backing up…",
            busy: running,
            icon: <DatabaseBackup aria-hidden="true" />,
            onRun: () => void backUpSelected(),
          }}
        >
          <div className="mt-1.5 flex flex-col gap-1 px-1">
            <details className="group">
              <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs text-muted hover:text-fg">
                <ChevronRight
                  className="size-3.5 transition-transform group-open:rotate-90"
                  aria-hidden="true"
                />
                What runs on each device
              </summary>
              {settings ? <CommandLine commands={settings.commands} vendors={runVendors} /> : null}
            </details>
          </div>
        </TargetBar>
      ) : (
        <p className="rounded-md border border-border bg-raised/60 px-3 py-2 text-sm text-muted">
          Your account is read-only: you can view and compare backups, but not run them.
        </p>
      )}

      {error ? (
        <p className="rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down">
          {error}
        </p>
      ) : null}
      {backup.error ? (
        <p className="rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down">
          {backup.error}
        </p>
      ) : null}
      {backup.run ? (
        <div ref={runBox} className="scroll-mt-4">
          <RunProgress
            run={backup.run}
            canCancel={canRun}
            onCancel={() => void backup.cancel()}
            onDismiss={backup.dismiss}
          >
            {backup.run.results?.length ? <ResultsBox results={backup.run.results} /> : null}
          </RunProgress>
        </div>
      ) : null}

      <div>
        <div
          role="tablist"
          aria-label="Config Backups"
          onKeyDown={onTabKeys}
          className={cn("mb-4", tabRowClass)}
        >
          {tabs.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                onClick={() => setTab(item.id)}
                className={cn(
                  tabClass,
                  active
                    ? "border-accent font-medium text-fg"
                    : "border-transparent text-muted hover:text-fg",
                )}
              >
                <Icon className="size-4" aria-hidden="true" />
                {item.label}
                {item.count !== undefined ? (
                  <span className="text-xs tabular-nums text-muted">{item.count}</span>
                ) : null}
                {item.alert ? (
                  <span
                    className="size-1.5 rounded-full bg-down-led"
                    aria-label="Some devices failed"
                  />
                ) : null}
              </button>
            );
          })}
        </div>

        {tab === "status" ? (
          <StatusTable
            rows={rows}
            onBrowse={(ip) => navUpdate({ tab: "browse", device: ip, version: undefined })}
          />
        ) : tab === "jobs" ? (
          jobs ? (
            <JobsPanel
              view={jobs}
              inventory={inventory.view}
              canEdit={canEdit}
              canRun={canRun}
              scheduleOn={scheduleOn}
              running={running}
              defaultCommands={settings?.commands ?? null}
              commandsOn={commandsOn}
              onView={setJobs}
              onRun={(job, jobLogin) =>
                run(() => runBackupJob({ data: { id: job.id, ...(jobLogin ?? {}) } }))
              }
            />
          ) : (
            <p className="text-xs text-muted">Loading the jobs…</p>
          )
        ) : tab === "browse" ? (
          <BackupBrowser
            rows={rows}
            canEdit={canEdit}
            device={navParams.device ?? null}
            version={navParams.version ?? null}
            onPick={(ip, id, replace) =>
              navUpdate({ device: ip ?? undefined, version: id ?? undefined }, replace)
            }
            onChanged={() => void reload()}
          />
        ) : settings ? (
          <div className="flex flex-col gap-5">
            <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 xl:grid-cols-2">
              <AccountPanel
                settings={settings}
                canEdit={canEdit}
                onSettings={(next) => {
                  setSettings(next);
                  void reload();
                }}
              />
              {storage ? <StorageCard storage={storage} /> : null}
              <EncryptionPanel
                settings={settings}
                canEdit={canEdit}
                storageMode={storage?.place ? storage.mode : null}
                onSettings={setSettings}
              />
            </div>
            <CommandsPanel
              settings={settings}
              listVendors={listVendors}
              unlocked={commandsOn}
              canEdit={canEdit}
              onSettings={setSettings}
            />
          </div>
        ) : null}
      </div>

      {finished && !backup.running ? (
        <FinishedNote
          run={finished}
          onView={() => {
            setFinished(null);
            runBox.current?.scrollIntoView({ behavior: "smooth", block: "start" });
          }}
          onClose={() => setFinished(null)}
        />
      ) : null}
    </div>
  );
}

type PageTab = "status" | "jobs" | "browse" | "settings";
const PAGE_TABS: readonly PageTab[] = ["status", "jobs", "browse", "settings"];

/** Every device with how its backups stand. */
function StatusTable({ rows, onBrowse }: { rows: SwitchStatus[]; onBrowse: (ip: string) => void }) {
  return (
    <Panel bodyClassName="p-0">
      {rows.length === 0 ? (
        <Empty title="No devices yet">
          Add devices on the Devices page (under Inventory). Their backups show up here.
        </Empty>
      ) : (
        <div className={cn(tableWrap, "rounded-none border-0")}>
          <table className="w-full text-left text-sm">
            <thead className={tableHead}>
              <tr>
                <th className={th}>Device</th>
                <th className={th}>Versions</th>
                <th className={th}>Newest version</th>
                <th className={th}>Last backup</th>
                <th className={th} />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.ip} className={tr}>
                  <td className={td}>
                    <div className="flex items-center gap-2 font-medium text-fg">
                      {row.name}
                      {row.vendor !== "cisco" ? (
                        <Badge>{vendorProfile(row.vendor).short}</Badge>
                      ) : null}
                    </div>
                    <div className="font-mono text-xs text-muted">{row.ip}</div>
                  </td>
                  <td className={cn(td, "tabular-nums")}>{row.versions}</td>
                  <td className={cn(td, "whitespace-nowrap text-muted")}>{when(row.lastSaved)}</td>
                  <td className={td}>
                    {row.lastOk === null ? (
                      <span className="text-muted">Never</span>
                    ) : row.lastOk ? (
                      <Status kind="up">{when(row.lastChecked)}</Status>
                    ) : (
                      <span title={row.lastError ?? undefined}>
                        <Status kind="down">Failed</Status>
                        <span className="block max-w-64 truncate text-xs text-down">
                          {row.lastError}
                        </span>
                      </span>
                    )}
                  </td>
                  <td className={cn(td, "text-right")}>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={row.versions === 0}
                      onClick={() => onBrowse(row.ip)}
                    >
                      Browse
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

/** "Backup finished" in the bottom corner, so the end of a run is seen wherever the page is scrolled. */
function FinishedNote({
  run,
  onView,
  onClose,
}: {
  run: RunSnapshot;
  onView: () => void;
  onClose: () => void;
}) {
  const results = run.results ?? [];
  const failed = results.filter((row) => !row.ok).length;
  const saved = results.length - failed;
  const bad = failed > 0 || run.state === "failed";
  return (
    <div
      role="status"
      className={cn(
        "fixed bottom-4 right-4 z-40 flex max-w-sm items-start gap-3 rounded-lg border bg-surface px-4 py-3 shadow-lg",
        bad ? "border-down/40" : "border-up/40",
      )}
    >
      <span
        className={cn("mt-1.5 size-2.5 shrink-0 rounded-full", bad ? "bg-down-led" : "bg-up-led")}
        aria-hidden="true"
      />
      <div className="min-w-0 text-sm">
        <p className="font-medium text-fg">
          {run.state === "cancelled"
            ? "Backup cancelled"
            : run.state === "failed"
              ? "Backup stopped"
              : "Backup finished"}
        </p>
        <p className="text-muted">
          {saved} backed up{failed ? <span className="text-down"> · {failed} failed</span> : null}
        </p>
        <button
          type="button"
          onClick={onView}
          className="mt-1 text-sm font-medium text-accent hover:underline"
        >
          View details
        </button>
      </div>
      <button
        type="button"
        onClick={onClose}
        className="text-muted hover:text-fg"
        aria-label="Close"
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}

function CommandLine({
  commands,
  vendors,
}: {
  commands: Record<VendorId, string[]>;
  vendors: VendorId[];
}) {
  const [picked, setPicked] = useState<VendorId | null>(null);
  const vendor = picked && vendors.includes(picked) ? picked : vendors[0];
  const profile = vendorProfile(vendor);
  const all = [...profile.backup.before, ...commands[vendor], ...profile.backup.after];
  return (
    <div className="mt-3 rounded-md border border-border bg-raised/60 px-3 py-2">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] font-medium uppercase tracking-wide text-muted">
          Runs on each {profile.short} {profile.kind}
        </p>
        {vendors.length > 1 ? (
          <div className="flex gap-1" role="group" aria-label="Show the commands for">
            {vendors.map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => setPicked(id)}
                aria-pressed={id === vendor}
                className={cn(
                  "rounded px-1.5 py-0.5 text-[11px]",
                  id === vendor
                    ? "bg-accent-soft font-medium text-accent"
                    : "text-muted hover:text-fg",
                )}
              >
                {vendorProfile(id).short}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <ol className="space-y-0.5 font-mono text-[13px] text-fg">
        {all.map((command, index) => (
          <li key={`${index}-${command}`} className="flex gap-2">
            <span className="w-4 shrink-0 text-right text-faint">{index + 1}</span>
            <span className="break-all">{command}</span>
          </li>
        ))}
      </ol>
      {vendor === "fortigate" ? (
        <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
          FortiOS has no per-session paging setting, so PortBee answers its --More-- prompts instead
          of changing the console settings.
        </p>
      ) : null}
    </div>
  );
}

function ResultsBox({ results }: { results: RunResult[] }) {
  const saved = results.filter((row) => row.ok && row.changed).length;
  const same = results.filter((row) => row.ok && !row.changed).length;
  const failed = results.filter((row) => !row.ok);
  return (
    <div className="rounded-md border border-border bg-surface px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
        <Status kind="up">{saved} saved</Status>
        <Status kind="off">{same} unchanged</Status>
        {failed.length ? <Status kind="down">{failed.length} failed</Status> : null}
      </div>
      {failed.length ? (
        <ul className="mt-2 space-y-1 text-xs text-down">
          {failed.map((row) => (
            <li key={row.ip}>
              <span className="font-medium">{row.name}</span> ({row.ip}): {row.error}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** How many versions are kept, and where the logins backups use are kept (the Devices page). */
function AccountPanel({
  settings,
  canEdit,
  onSettings,
}: {
  settings: BackupSettings;
  canEdit: boolean;
  onSettings: (next: BackupSettings) => void;
}) {
  const [keep, setKeep] = useState(String(settings.keep));
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function saveAtOnce(atOnce: number) {
    setBusy(true);
    setNote(null);
    try {
      onSettings(await setBackupAtOnce({ data: { atOnce: atOnce as 1 | 3 | 5 | 10 } }));
      setNote({
        ok: true,
        text: `Saved: ${atOnce === 1 ? "one device at a time" : `${atOnce} devices at once`}.`,
      });
    } catch (err) {
      setNote({
        ok: false,
        text: message(err, "Could not save how many devices are backed up at once. Try again."),
      });
    } finally {
      setBusy(false);
    }
  }

  async function saveKeep() {
    setBusy(true);
    setNote(null);
    try {
      onSettings(await setBackupKeep({ data: { keep: Number(keep) } }));
      setNote({ ok: true, text: "Saved." });
    } catch (err) {
      setNote({
        ok: false,
        text: message(err, "Could not save how many backups are kept. Try again."),
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Versions and logins">
      <div className="flex flex-col gap-4">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void saveKeep();
          }}
        >
          <Field
            label="Versions to keep per device"
            hint="Every backup keeps a new version; beyond this number, the oldest are deleted."
            className="min-w-48 flex-1"
          >
            <Input
              type="number"
              min={1}
              max={365}
              value={keep}
              disabled={!canEdit}
              onChange={(event) => setKeep(event.target.value)}
            />
          </Field>
          {canEdit ? (
            <Button
              type="submit"
              size="sm"
              variant="secondary"
              className="h-9"
              disabled={busy || keep === String(settings.keep)}
            >
              Save
            </Button>
          ) : null}
        </form>

        <div className="flex flex-wrap items-end gap-2">
          <Field
            label="Devices backed up at once"
            hint="More is quicker for many devices, but each is an SSH sign-in at the same moment, and a TACACS or RADIUS check."
            className="min-w-48 flex-1"
          >
            <select
              value={settings.atOnce}
              disabled={!canEdit || busy}
              onChange={(event) => void saveAtOnce(Number(event.target.value))}
              className="h-9 w-full min-w-0 rounded-md border border-field bg-surface px-2 text-sm text-fg"
            >
              {[1, 3, 5, 10].map((count) => (
                <option key={count} value={count}>
                  {count === 1 ? "1 (one after another)" : count}
                  {count === 5 ? " (standard)" : ""}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <div className="border-t border-border pt-4">
          <p className="mb-1 text-[13px] font-medium text-fg">Logins</p>
          <p className="mb-2 text-xs leading-relaxed text-muted">
            Backups sign in to each device with its login, kept in one place for every tool: Devices
            → Logins. Scheduled jobs use the shared logins. Use an account that can read the full
            config (on Cisco, privilege 15).
          </p>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => window.dispatchEvent(new Event("portbee:open-devices"))}
          >
            <KeyRound aria-hidden="true" />
            Logins on the Devices page
          </Button>
        </div>
        {note ? (
          <p className={cn("text-xs", note.ok ? "text-up" : "text-down")}>{note.text}</p>
        ) : null}
      </div>
    </Panel>
  );
}

function CommandsPanel({
  settings,
  listVendors,
  unlocked,
  canEdit,
  onSettings,
}: {
  settings: BackupSettings;
  /** Vendors in the device list; they are listed first. */
  listVendors: VendorId[];
  unlocked: boolean;
  canEdit: boolean;
  onSettings: (next: BackupSettings) => void;
}) {
  const order = [
    ...listVendors,
    ...VENDORS.map((v) => v.id).filter((id) => !listVendors.includes(id)),
  ];
  // Which vendor's commands are shown is in the address too (&vendor=fortigate).
  const [vendor, setVendor] = useNavChoice<VendorId>(
    "backups",
    "vendor",
    order,
    order[0] ?? "cisco",
  );
  const profile = vendorProfile(vendor);
  const current = settings.commands[vendor];
  const [text, setText] = useState(current.join("\n"));
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const editable = unlocked && canEdit;
  const isDefault = current.join("\n") === profile.backup.defaultCommands.join("\n");
  const { before, after } = profile.backup;
  const customCount = VENDORS.filter(
    (item) => settings.commands[item.id].join("\n") !== item.backup.defaultCommands.join("\n"),
  ).length;

  useEffect(() => setText(current.join("\n")), [current]);

  async function save(reset: boolean) {
    setBusy(true);
    setNote(null);
    try {
      const commands = text.split("\n");
      const next = await setBackupCommands({ data: { vendor, commands, reset } });
      onSettings(next);
      setNote({
        ok: true,
        text: reset
          ? `${profile.short}: back to the standard commands.`
          : `${profile.short} commands saved.`,
      });
    } catch (err) {
      setNote({ ok: false, text: message(err, "Could not save the commands.") });
    } finally {
      setBusy(false);
    }
  }

  const fixed = (lines: string[], label: string, edge: "top" | "bottom") =>
    lines.length ? (
      <div
        className={cn(
          "flex items-center justify-between gap-3 bg-raised/60 px-3 py-1.5 font-mono text-[13px] text-muted",
          edge === "top" ? "border-b border-border" : "border-t border-border",
        )}
      >
        <span>{lines.join(" · ")}</span>
        <span className="shrink-0 font-sans text-[11px]">{label}</span>
      </div>
    ) : null;

  return (
    <AdvancedSection
      summary={`Backup commands: ${customCount ? `custom for ${customCount} ${customCount === 1 ? "vendor" : "vendors"}` : "standard"}`}
      locked="Backup commands: change what runs on each vendor's devices, or add more commands."
    >
      <div className="flex flex-col gap-3">
        <p className="flex items-center gap-2 text-sm font-medium text-fg">
          Backup commands{" "}
          {isDefault ? <Badge>Standard</Badge> : <Badge variant="accent">Custom</Badge>}
        </p>
        <div
          className="flex flex-wrap gap-1"
          role="tablist"
          aria-label="Vendor"
          onKeyDown={onTabKeys}
        >
          {order.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={id === vendor}
              tabIndex={id === vendor ? 0 : -1}
              onClick={() => {
                setVendor(id);
                setNote(null);
              }}
              className={cn(
                "rounded-md border px-2.5 py-1 text-xs",
                id === vendor
                  ? "border-accent bg-accent-soft font-medium text-fg"
                  : "border-border text-muted hover:text-fg",
              )}
            >
              {vendorProfile(id).short}
              {listVendors.includes(id) ? null : (
                <span className="ml-1 text-faint">(none in list)</span>
              )}
            </button>
          ))}
        </div>
        <p className="text-xs leading-relaxed text-muted">
          What PortBee runs on each {profile.short} {profile.kind}, in order.{" "}
          {before.length ? (
            <>
              It always sends <span className="font-mono text-fg">{before.join(", ")}</span> first
              {after.length ? (
                <>
                  {" "}
                  and <span className="font-mono text-fg">{after.join(", ")}</span> at the end
                </>
              ) : null}
              .{" "}
            </>
          ) : vendor === "fortigate" ? (
            "FortiOS pages its output; PortBee answers the --More-- prompts so no setting is changed. "
          ) : vendor === "other" ? (
            "PortBee does not know these devices, so it sends one command at a time and answers --More-- prompts. Put the commands that show the configuration first. "
          ) : null}
          Only commands that read ({profile.backup.allowedText}) are allowed, so a backup can never
          change the device. Every backup keeps a new version, marked when the config changed since
          the previous version.
          {profile.status === "beta"
            ? " Built from the vendor's documentation: tell us if a command fails on your model."
            : ""}
        </p>
        {editable ? (
          <>
            <div className="overflow-hidden rounded-md border border-border-strong">
              {fixed(before, "always sent first", "top")}
              <Textarea
                value={text}
                onChange={(event) => setText(event.target.value)}
                rows={6}
                spellCheck={false}
                className="rounded-none border-0 font-mono text-[13px] focus-visible:ring-0"
                aria-label={`${profile.short} backup commands, one per line`}
              />
              {fixed(after, "always sent last", "bottom")}
            </div>
            <div className="flex flex-wrap gap-1">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => void save(false)}
              >
                Save {profile.short} commands
              </Button>
              {!isDefault ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void save(true)}
                >
                  Use the standard commands
                </Button>
              ) : null}
            </div>
          </>
        ) : (
          <pre className="rounded-md border border-border bg-raised/50 px-3 py-2 font-mono text-[13px] leading-relaxed text-fg">
            {[...before, ...current, ...after].join("\n")}
          </pre>
        )}
        {!unlocked ? (
          <LockedNote feature={FEATURES.backupCommands}>
            Changing these commands or adding more.
          </LockedNote>
        ) : null}
        {note ? (
          <p className={cn("text-xs", note.ok ? "text-up" : "text-down")}>{note.text}</p>
        ) : null}
      </div>
    </AdvancedSection>
  );
}
