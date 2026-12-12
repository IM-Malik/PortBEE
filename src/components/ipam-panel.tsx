import { useNavParams } from "@/lib/nav/context";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  Archive,
  CalendarClock,
  FileDown,
  FileUp,
  MoreHorizontal,
  Plus,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { IpamAdvanced } from "@/components/ipam/advanced";
import { ImportPanel } from "@/components/ipam/import-panel";
import { NetDetail } from "@/components/ipam/net-detail";
import { type EditFields } from "@/components/ipam/parts";
import { SpaceMap } from "@/components/ipam/space-map";
import { selectClass } from "@/components/ipam/styles";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { Progress } from "@/components/ui/progress";
import { isCancelled } from "@/lib/cancelled";
import { isLocked } from "@/lib/edition";
import { refreshLicense, useLicense } from "@/lib/license/use-license";
import { parseCidr } from "@/lib/ipam/cidr";
import { networksToCsv } from "@/lib/ipam/csv";
import { downloadText, today } from "@/lib/ipam/download";
import { useSwitchLogin } from "@/lib/macfind/use-login";
import {
  addIpamNet,
  deleteIpamNet,
  getIpam,
  getScanSchedules,
  importIpamNets,
  restoreIpam,
  scanIpamNet,
  setIpamAddress,
  updateIpamNet,
} from "@/lib/ipam/functions";
import { fmt } from "@/lib/ipam/format";
import type { IpamNet } from "@/lib/ipam/types";
import { ScanSchedules } from "@/components/ipam/scan-schedules";
import { Modal } from "@/components/ui/modal";
import { useCan } from "@/lib/users/me";
import { friendlyError } from "@/lib/errors";

type Relation = "none" | "child" | "parent";

type Bulk = {
  done: number;
  total: number;
  current: string | null;
  errors: string[];
  finished: boolean;
  stopped: boolean;
};

type PendingRestore = { fileName: string; nets: IpamNet[] };

const menuItem =
  "flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-sm text-fg outline-none data-[highlighted]:bg-raised";

// Validation failures from the server arrive as a long JSON list; friendlyError says something readable instead.
const messageOf = (err: unknown, fallback: string): string => friendlyError(err, fallback);

export function IpamPanel() {
  const [nets, setNets] = useState<IpamNet[]>([]);
  const [cidr, setCidr] = useState("");
  const [name, setName] = useState("");
  const [vlan, setVlan] = useState("");
  const [relation, setRelation] = useState<Relation>("none");
  const [otherId, setOtherId] = useState("");
  const [adding, setAdding] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [finding, setFinding] = useState(false);
  const canEdit = useCan("ipam", "manage");
  const canUse = useCan("ipam", "use");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Which network is open, the address chosen in it, the import view and the scheduled-scans window are
  // in the address (?tool=ipam&net=10.1.4.0/22&ip=10.1.4.9), so Back, reloads and links open the same place.
  const [navParams, navUpdate] = useNavParams("ipam");
  const [scanning, setScanning] = useState<string | null>(null);
  const [bulk, setBulk] = useState<Bulk | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const view: "detail" | "import" = navParams.view === "import" ? "import" : "detail";
  const [pendingRestore, setPendingRestore] = useState<PendingRestore | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [loaded, setLoaded] = useState(false);
  // Scheduled scans live in a drawer on the side, opened from the Schedules button.
  const schedulesOpen = navParams.schedules === "open";
  const setSchedulesOpen = (open: boolean) => navUpdate({ schedules: open ? "open" : undefined });
  const [scheduleCount, setScheduleCount] = useState<{ total: number; failing: boolean }>({
    total: 0,
    failing: false,
  });
  const login = useSwitchLogin();

  const restoreInput = useRef<HTMLInputElement>(null);
  const addForm = useRef<HTMLFormElement>(null);
  const stopBulk = useRef(false);
  // Lets Cancel stop the scan that is running right now.
  const abortScan = useRef<AbortController | null>(null);
  const netsRef = useRef<IpamNet[]>([]);
  useEffect(() => {
    netsRef.current = nets;
  }, [nets]);

  async function load() {
    setError(null);
    // The count on the Schedules button; the list itself loads when the drawer opens.
    void getScanSchedules()
      .then((view) =>
        setScheduleCount({
          total: view.schedules.length,
          failing: view.schedules.some((row) => row.lastRun?.failed.length),
        }),
      )
      .catch(() => undefined);
    try {
      const rows = await getIpam();
      setNets(Array.isArray(rows) ? rows : []);
      setLoaded(true);
    } catch (err) {
      setError(friendlyError(err, "Could not load networks."));
    }
  }

  // Load saved networks when the tool opens.
  useEffect(() => {
    void load();
  }, []);

  // Critical devices are checked on their own every few minutes and their rows follow, so the
  // networks are read again every minute while any address is critical (not during a scan).
  const scanningRef = useRef(false);
  useEffect(() => {
    scanningRef.current = Boolean(scanning || (bulk && !bulk.finished));
  }, [scanning, bulk]);
  const anyCritical = nets.some((net) =>
    Object.values(net.addresses ?? {}).some((entry) => entry?.critical),
  );
  useEffect(() => {
    if (!anyCritical) return;
    const timer = window.setInterval(() => {
      if (scanningRef.current || document.hidden) return;
      void getIpam()
        .then((rows) => {
          if (!scanningRef.current && Array.isArray(rows)) setNets(rows);
        })
        .catch(() => undefined);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [anyCritical]);

  const roots = useMemo(
    () =>
      (Array.isArray(nets) ? nets : []).filter(
        (net) => net && (!net.parentId || !nets.some((row) => row.id === net.parentId)),
      ),
    [nets],
  );

  // The network named in the address; otherwise the first one, so there is always something to show.
  const selectedId =
    (navParams.net ? nets.find((net) => net.cidr === navParams.net)?.id : undefined) ??
    roots[0]?.id ??
    nets[0]?.id ??
    null;
  /** Opens a network (by its CIDR) in the detail view; none opens the first one. */
  function showCidr(cidr: string | null, replace = false) {
    navUpdate({ net: cidr ?? undefined, ip: undefined, view: undefined }, replace);
  }
  function showNet(id: string | null) {
    showCidr(id ? (nets.find((net) => net.id === id)?.cidr ?? null) : null);
  }
  const selected = nets.find((net) => net.id === selectedId) ?? null;
  // No more subnets can be added once IPAM holds as many as the license allows.
  const limits = useLicense().limits;
  const subnetLimit = limits.subnets;
  const full = subnetLimit !== null && nets.length >= subnetLimit;
  // Subnets past the limit (from an ended license, or added to the data file by hand) are read-only.
  const lockedIds = useMemo(
    () => new Set(nets.filter((_, index) => isLocked(index, subnetLimit)).map((net) => net.id)),
    [nets, subnetLimit],
  );
  const restoreTooBig =
    pendingRestore !== null &&
    subnetLimit !== null &&
    pendingRestore.nets.length > Math.max(subnetLimit, nets.length);
  // Keep the counts on the License page up to date.
  const netCount = nets.length;
  useEffect(() => {
    if (loaded) void refreshLicense().catch(() => undefined);
  }, [netCount, loaded]);

  async function add() {
    setAdding(true);
    setError(null);
    try {
      const rows = await addIpamNet({
        data: { cidr, name, vlan, relation, otherId: relation === "none" ? undefined : otherId },
      });
      setNets(rows);

      // Jump to the network that was just added, and make sure it is visible.
      const parsed = parseCidr(cidr);
      const created = "error" in parsed ? undefined : rows.find((row) => row.cidr === parsed.cidr);
      if (created) showCidr(created.cidr);

      setCidr("");
      setName("");
      setVlan("");
      setShowAdd(false);
    } catch (err) {
      setError(friendlyError(err, "Could not add that network."));
    } finally {
      setAdding(false);
    }
  }

  /** A free block was clicked: open the add form with the subnet that fits there. */
  function pickFree(free: string) {
    setCidr(free);
    setRelation("none");
    setOtherId("");
    setShowAdd(true);
    requestAnimationFrame(() => {
      addForm.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      addForm.current?.querySelector<HTMLInputElement>("input[name=name]")?.focus();
    });
  }

  async function saveEdit(id: string, fields: EditFields) {
    setError(null);
    try {
      setNets(await updateIpamNet({ data: { id, ...fields } }));
      setEditing(null);
    } catch (err) {
      setError(friendlyError(err, "Could not save that network."));
    }
  }

  async function remove(id: string) {
    setError(null);
    setNets(await deleteIpamNet({ data: { id } }));
    // The deleted network was the one in the address: show the first one instead.
    if (id === selectedId) showCidr(null, true);
  }

  async function scan(id: string) {
    const controller = new AbortController();
    abortScan.current = controller;
    setScanning(id);
    setError(null);
    try {
      const updated = await scanIpamNet({
        data: {
          id,
          ...login.send,
        },
        signal: controller.signal,
      });
      setNets((prev) => prev.map((net) => (net.id === id ? updated : net)));
    } catch (err) {
      if (isCancelled(err, controller.signal)) setNotice("Scan cancelled. Nothing was changed.");
      else setError(friendlyError(err, "Scan failed."));
    } finally {
      abortScan.current = null;
      setScanning(null);
    }
  }

  /** Scan several networks one after another, so the machine is not flooded. */
  async function scanMany(ids: string[]) {
    stopBulk.current = false;
    setError(null);
    setBulk({
      done: 0,
      total: ids.length,
      current: null,
      errors: [],
      finished: false,
      stopped: false,
    });
    const errors: string[] = [];
    let done = 0;
    for (const id of ids) {
      if (stopBulk.current) break;
      const label = netsRef.current.find((net) => net.id === id)?.cidr ?? id;
      setBulk((prev) => (prev ? { ...prev, current: label } : prev));
      setScanning(id);
      const controller = new AbortController();
      abortScan.current = controller;
      try {
        const updated = await scanIpamNet({
          data: {
            id,
            ...login.send,
          },
          signal: controller.signal,
        });
        setNets((prev) => prev.map((net) => (net.id === id ? updated : net)));
      } catch (err) {
        // Cancel now: this network was not finished, so it is not counted and the rest are skipped.
        if (isCancelled(err, controller.signal)) {
          stopBulk.current = true;
          break;
        }
        errors.push(`${label}: ${messageOf(err, "Scan failed.")}`);
      } finally {
        abortScan.current = null;
      }
      done += 1;
      setBulk((prev) => (prev ? { ...prev, done, errors: [...errors] } : prev));
    }
    setScanning(null);
    setBulk((prev) =>
      prev ? { ...prev, current: null, finished: true, stopped: stopBulk.current } : prev,
    );
  }

  async function saveAddress(
    id: string,
    ip: string,
    note: string,
    reserved: boolean,
    critical: boolean,
  ) {
    setNets(await setIpamAddress({ data: { id, ip, note, reserved, critical } }));
  }

  async function addSubnet(newCidr: string, newName: string, newVlan: string) {
    setNets(
      await addIpamNet({ data: { cidr: newCidr, name: newName, vlan: newVlan, relation: "none" } }),
    );
  }

  async function importRows(rows: { cidr: string; name: string; vlan: string }[]) {
    const result = await importIpamNets({ data: { rows } });
    setNets(result.nets);
    return { added: result.added, skipped: result.skipped };
  }

  function exportNetworks() {
    downloadText(`ipam-networks-${today()}.csv`, networksToCsv(nets), "text/csv");
  }

  function backup() {
    const file = { app: "portbee-ipam", version: 1, exportedAt: new Date().toISOString(), nets };
    downloadText(`ipam-backup-${today()}.json`, JSON.stringify(file, null, 2), "application/json");
    setNotice(`Backed up ${nets.length} ${nets.length === 1 ? "network" : "networks"}.`);
  }

  async function chooseRestore(file: File | undefined) {
    if (!file) return;
    setError(null);
    try {
      const parsed = JSON.parse(await file.text()) as unknown;
      const list = Array.isArray(parsed) ? parsed : (parsed as { nets?: unknown } | null)?.nets;
      if (
        !Array.isArray(list) ||
        list.some((item) => typeof item !== "object" || item === null || !("cidr" in item))
      ) {
        throw new Error("bad");
      }
      setPendingRestore({ fileName: file.name, nets: list as IpamNet[] });
    } catch {
      setPendingRestore(null);
      setError("That file is not an IPAM export.");
    }
  }

  async function confirmRestore() {
    if (!pendingRestore) return;
    setRestoring(true);
    setError(null);
    try {
      const restored = await restoreIpam({ data: { nets: pendingRestore.nets } });
      setNets(restored);
      showCidr(null);
      setEditing(null);
      setNotice(
        `Restored ${restored.length} ${restored.length === 1 ? "network" : "networks"} from ${pendingRestore.fileName}.`,
      );
      setPendingRestore(null);
    } catch (err) {
      setError(messageOf(err, "That file is not a valid IPAM backup."));
    } finally {
      setRestoring(false);
    }
  }

  const busy = scanning !== null;

  return (
    <div className="flex flex-col gap-5">
      {error ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down">
          <span className="flex-1">{error}</span>
          {!loaded ? (
            <Button type="button" variant="secondary" size="sm" onClick={() => void load()}>
              Retry loading networks
            </Button>
          ) : null}
        </div>
      ) : null}

      {notice ? (
        <div className="flex items-center gap-3 rounded-md border border-up/30 bg-up/10 px-3 py-2 text-sm text-up">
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

      {pendingRestore ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-idle/30 bg-idle/10 px-3 py-2.5 text-sm">
          <p className="min-w-60 flex-1 text-fg">
            Restore {fmt(pendingRestore.nets.length)}{" "}
            {pendingRestore.nets.length === 1 ? "network" : "networks"} from{" "}
            <span className="font-medium">{pendingRestore.fileName}</span>? This replaces the{" "}
            {fmt(nets.length)} currently in IPAM. A copy of the current data is kept in the{" "}
            <span className="font-mono">data/backups</span> folder first.
            {restoreTooBig ? (
              <span className="mt-1 block text-down">
                This backup has more than the {subnetLimit} subnets the {limits.name} allows, so it
                cannot be restored.
              </span>
            ) : null}
          </p>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              disabled={restoring || restoreTooBig}
              onClick={() => void confirmRestore()}
            >
              {restoring ? "Restoring…" : "Restore"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setPendingRestore(null)}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {bulk ? (
        <div className="overflow-hidden rounded-md border border-border bg-surface">
          {!bulk.finished ? <Progress done={bulk.done} total={bulk.total} /> : null}
          <div className="flex flex-wrap items-center gap-3 px-3 py-2.5 text-sm">
            <p className="min-w-60 flex-1 text-fg">
              {bulk.finished ? (
                <>
                  {bulk.stopped ? "Stopped after" : "Scanned"} {bulk.done} of {bulk.total}{" "}
                  {bulk.total === 1 ? "network" : "networks"}.
                  {bulk.errors.length > 0 ? ` ${bulk.errors.length} could not be scanned.` : ""}
                </>
              ) : (
                <>
                  Scanning {Math.min(bulk.done + 1, bulk.total)} of {bulk.total}
                  {bulk.current ? (
                    <span className="font-mono text-muted">: {bulk.current}</span>
                  ) : null}
                </>
              )}
            </p>
            {bulk.finished ? (
              <Button type="button" size="sm" variant="secondary" onClick={() => setBulk(null)}>
                Dismiss
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => (stopBulk.current = true)}
                >
                  Stop after this one
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    stopBulk.current = true;
                    abortScan.current?.abort();
                  }}
                >
                  Cancel now
                </Button>
              </>
            )}
          </div>
          {bulk.finished && bulk.errors.length > 0 ? (
            <ul className="space-y-0.5 border-t border-border px-3 py-2 font-mono text-xs text-down">
              {bulk.errors.slice(0, 10).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-5">
        <Panel
          title={
            <span className="flex items-baseline gap-2">
              Networks
              <span
                className={
                  full ? "text-xs font-normal text-idle" : "text-xs font-normal text-muted"
                }
              >
                {subnetLimit === null ? nets.length : `${nets.length} of ${subnetLimit}`}
              </span>
            </span>
          }
          bodyClassName="p-0"
          actions={
            <>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setSchedulesOpen(true)}
                title="Scan chosen subnets on their own, on a schedule"
                aria-label={`Scheduled scans${scheduleCount.total ? `: ${scheduleCount.total}` : ""}${scheduleCount.failing ? ", a last run had failures" : ""}`}
                className="relative"
              >
                <CalendarClock aria-hidden="true" />
                Scan schedules
                {scheduleCount.total ? (
                  <span className="rounded bg-raised px-1 text-[11px] font-medium text-muted">
                    {scheduleCount.total}
                  </span>
                ) : null}
                {scheduleCount.failing ? (
                  <span
                    className="absolute -right-1 -top-1 size-2.5 rounded-full bg-down-led ring-2 ring-surface"
                    aria-hidden="true"
                  />
                ) : null}
              </Button>
              <Button
                type="button"
                variant={showAdd ? "secondary" : "default"}
                size="sm"
                className={canEdit ? undefined : "hidden"}
                disabled={full && !showAdd}
                title={full ? `The ${limits.name} allows up to ${subnetLimit} subnets.` : undefined}
                onClick={() => setShowAdd((value) => !value)}
              >
                {showAdd ? <X aria-hidden="true" /> : <Plus aria-hidden="true" />}
                {showAdd ? "Close" : "Add network"}
              </Button>
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="w-8 px-0"
                    aria-label="Import, export and backup"
                  >
                    <MoreHorizontal aria-hidden="true" />
                  </Button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    align="end"
                    sideOffset={6}
                    className="z-50 min-w-60 rounded-lg border border-border-strong bg-surface p-1.5 shadow-lg"
                  >
                    <DropdownMenu.Item
                      className={menuItem}
                      disabled={!canEdit}
                      onSelect={() => {
                        navUpdate({ view: "import", ip: undefined });
                        setShowAdd(false);
                      }}
                    >
                      <FileUp className="size-4 text-muted" aria-hidden="true" />
                      Import networks…
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      className={menuItem}
                      disabled={nets.length === 0}
                      onSelect={exportNetworks}
                    >
                      <FileDown className="size-4 text-muted" aria-hidden="true" />
                      Export networks (CSV)
                    </DropdownMenu.Item>
                    <DropdownMenu.Separator className="my-1.5 h-px bg-border" />
                    <DropdownMenu.Item
                      className={menuItem}
                      disabled={nets.length === 0}
                      onSelect={backup}
                    >
                      <Archive className="size-4 text-muted" aria-hidden="true" />
                      Export all networks (JSON)
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      className={menuItem}
                      disabled={!canEdit}
                      onSelect={() => restoreInput.current?.click()}
                    >
                      <Upload className="size-4 text-muted" aria-hidden="true" />
                      Restore from a JSON export…
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </>
          }
        >
          <input
            ref={restoreInput}
            type="file"
            accept=".json,application/json"
            className="sr-only"
            tabIndex={-1}
            aria-label="Choose a backup file to restore"
            onChange={(event) => {
              void chooseRestore(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
          {lockedIds.size > 0 ? (
            <p className="border-b border-border bg-down/10 px-4 py-2.5 text-xs leading-relaxed text-down">
              {lockedIds.size} {lockedIds.size === 1 ? "network is" : "networks are"} over the{" "}
              {limits.name} limit of {subnetLimit}, so {lockedIds.size === 1 ? "it is" : "they are"}{" "}
              read-only and not scanned. Nothing was deleted. Renew or upgrade the license in
              Settings → License, or delete other subnets to unlock{" "}
              {lockedIds.size === 1 ? "it" : "them"}.
            </p>
          ) : full && canEdit ? (
            <p className="border-b border-border bg-idle/10 px-4 py-2.5 text-xs leading-relaxed text-idle">
              IPAM is full. The {limits.name} allows up to {subnetLimit} subnets, nested or not.
              Delete a subnet to add another.
            </p>
          ) : null}
          {showAdd ? (
            <form
              ref={addForm}
              className="grid grid-cols-2 gap-x-3 gap-y-3.5 border-b border-border bg-raised/50 p-4 md:grid-cols-4"
              onSubmit={(event) => {
                event.preventDefault();
                void add();
              }}
            >
              <Field
                label="Network"
                hint="Like 10.33.39.0/23."
                className="col-span-2 md:col-span-1"
              >
                <Input
                  value={cidr}
                  onChange={(event) => setCidr(event.target.value)}
                  spellCheck={false}
                  className="font-mono"
                  autoFocus
                />
              </Field>
              <Field label="Name" hint="Optional, like Floor 3.">
                <Input
                  name="name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  spellCheck={false}
                />
              </Field>
              <Field label="VLAN" hint="Optional, a number.">
                <Input
                  value={vlan}
                  onChange={(event) => setVlan(event.target.value)}
                  inputMode="numeric"
                  spellCheck={false}
                />
              </Field>
              <Field label="Place it" className="col-span-2 md:col-span-1">
                <select
                  value={relation}
                  onChange={(event) => setRelation(event.target.value as Relation)}
                  className={selectClass}
                >
                  <option value="none">Place automatically</option>
                  <option value="child">Child of another network</option>
                  <option value="parent">Parent of another network</option>
                </select>
              </Field>
              {relation !== "none" ? (
                <Field
                  label={relation === "child" ? "Parent" : "Child"}
                  className="col-span-2 md:col-span-4"
                >
                  <select
                    value={otherId}
                    onChange={(event) => setOtherId(event.target.value)}
                    className={selectClass}
                  >
                    <option value="">Choose a network</option>
                    {nets.map((net) => (
                      <option key={net.id} value={net.id}>
                        {net.cidr}
                        {net.name ? ` · ${net.name}` : ""}
                      </option>
                    ))}
                  </select>
                </Field>
              ) : null}
              <div className="col-span-2 flex flex-wrap items-center gap-3 md:col-span-4">
                <Button
                  type="submit"
                  disabled={adding || !cidr.trim()}
                  whyDisabled={!adding && "Type a network first, like 10.1.4.0/22."}
                >
                  {adding ? "Adding…" : "Add network"}
                </Button>
              </div>
            </form>
          ) : null}

          {roots.length === 0 ? (
            loaded ? (
              <Empty title="No networks yet">
                Add them in any order, or use the ⋯ menu to import a list. A smaller network is
                placed inside the one that contains it.
              </Empty>
            ) : error ? null : (
              <p className="px-4 py-6 text-sm text-muted">Loading networks…</p>
            )
          ) : (
            <div className="p-4">
              <IpamAdvanced
                nets={nets}
                lockedIds={lockedIds}
                onNets={setNets}
                onOpen={(netId, ip) => {
                  const cidr = nets.find((net) => net.id === netId)?.cidr;
                  if (cidr) navUpdate({ net: cidr, ip, view: undefined });
                }}
              />
              <SpaceMap
                nets={nets}
                lockedIds={lockedIds}
                selectedId={selectedId}
                canAdd={canEdit && !full}
                onSelect={showNet}
                onPickFree={pickFree}
              />
            </div>
          )}
        </Panel>

        {schedulesOpen ? (
          <Modal label="Scheduled scans" onClose={() => setSchedulesOpen(false)} side>
            <ScanSchedules
              nets={nets}
              lockedIds={lockedIds}
              canEdit={canEdit}
              canUse={canUse}
              onScanned={() => void load()}
              onChanged={(rows) =>
                setScheduleCount({
                  total: rows.length,
                  failing: rows.some((row) => row.lastRun?.failed.length),
                })
              }
              onClose={() => setSchedulesOpen(false)}
              className="min-h-full rounded-none border-y-0 border-r-0"
            />
          </Modal>
        ) : null}

        {view === "import" ? (
          <ImportPanel
            nets={nets}
            onImport={importRows}
            onClose={() => navUpdate({ view: undefined })}
          />
        ) : selected ? (
          <NetDetail
            key={selected.id}
            net={selected}
            nets={nets}
            lockedIds={lockedIds}
            scanning={scanning}
            busy={busy}
            editing={editing === selected.id}
            onScan={() => void scan(selected.id)}
            onCancelScan={() => abortScan.current?.abort()}
            onScanInside={(ids) => void scanMany(ids)}
            onEdit={(on) => setEditing(on ? selected.id : null)}
            onSave={(fields) => void saveEdit(selected.id, fields)}
            onDelete={() => void remove(selected.id)}
            onSelect={showNet}
            onSaveAddress={(ip, note, reserved, critical) =>
              saveAddress(selected.id, ip, note, reserved, critical)
            }
            onAddSubnet={addSubnet}
            finding={finding}
            onFinding={setFinding}
          />
        ) : roots.length ? (
          <Panel>
            <Empty title="Select a network">Pick a network above to see its addresses.</Empty>
          </Panel>
        ) : null}
      </div>
    </div>
  );
}
