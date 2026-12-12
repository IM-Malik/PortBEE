import { Download, Lock, Pencil, Radar, Search, SearchCheck, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavText } from "@/lib/nav/context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { Status, Tally } from "@/components/ui/status";
import { tableHead, tableWrap, td, th, tr } from "@/components/ui/table";
import { canScan, parseCidr, usableIps } from "@/lib/ipam/cidr";
import { hostsToCsv } from "@/lib/ipam/csv";
import { downloadText, today } from "@/lib/ipam/download";
import { fmt, formatPercent, formatWhen } from "@/lib/ipam/format";
import { ipOrder, leafDescendants, rollup, usedAddresses, usedPercent } from "@/lib/ipam/stats";
import { timeAgo } from "@/lib/ipam/time";
import type { IpamNet } from "@/lib/ipam/types";
import { useVendors } from "@/lib/oui/use-vendors";
import { cn } from "@/lib/utils";
import { AddressInspector, AddressMap } from "./address-map";
import { FreeAddresses } from "./free-addresses";
import { FreeFinder } from "./free-finder";
import { EditForm, Stat, UsageBar, type EditFields } from "./parts";
import { useCan } from "@/lib/users/me";
import { FEATURES, planFor } from "@/lib/edition";
import { friendlyError } from "@/lib/errors";
import { useAdvanced } from "@/lib/license/use-advanced";

export type DetailProps = {
  net: IpamNet;
  nets: IpamNet[];
  /** Subnets over the license limit: read-only, never scanned. */
  lockedIds: Set<string>;
  /** Id of the network being scanned right now, if any. */
  scanning: string | null;
  /** True while any scan is running, so the scan buttons wait their turn. */
  busy: boolean;
  editing: boolean;
  onScan: () => void;
  onCancelScan: () => void;
  onScanInside: (ids: string[]) => void;
  onEdit: (on: boolean) => void;
  onSave: (fields: EditFields) => void;
  onDelete: () => void;
  onSelect: (id: string) => void;
  onSaveAddress: (ip: string, note: string, reserved: boolean, critical: boolean) => Promise<void>;
  onAddSubnet: (cidr: string, name: string, vlan: string) => Promise<void>;
  /** The free subnet finder is open (kept open while moving between networks). */
  finding: boolean;
  onFinding: (on: boolean) => void;
};

export function NetDetail({
  net,
  nets,
  lockedIds,
  scanning,
  busy,
  editing,
  onScan,
  onCancelScan,
  onScanInside,
  onEdit,
  onSave,
  onDelete,
  onSelect,
  onSaveAddress,
  onAddSubnet,
  finding,
  onFinding,
}: DetailProps) {
  const [confirming, setConfirming] = useState(false);
  const canEdit = useCan("ipam", "manage");
  const mayScan = useCan("ipam", "use");
  const [upOnly, setUpOnly] = useState(false);
  // Reserved and Critical can be ticked right in the address list (IPAM at Use, like notes).
  const advanced = useAdvanced();
  const [savingIp, setSavingIp] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  // Finds addresses inside this subnet (not other subnets): by IP, hostname, MAC or note.
  const [query, setQuery] = useState("");
  // The address picked in the map or table is in the address bar too (&ip=10.1.4.9).
  const [selectedIp, setSelectedIp] = useNavText("ipam", "ip");

  const children = nets.filter((row) => row.parentId === net.id);
  const counts = rollup(net, nets);
  const free = Math.max(0, counts.total - counts.used);
  const percent = usedPercent(counts);
  const cidr = parseCidr(net.cidr);
  const leaf = children.length === 0;
  // Anything bigger than a /30 can hold a smaller subnet.
  const canSplit = !("error" in cidr) && cidr.prefix < 30;
  const locked = lockedIds.has(net.id);
  const scannable = leaf && !("error" in cidr) && canScan(cidr);
  const hosts = (Array.isArray(net.hosts) ? net.hosts : [])
    .slice()
    .sort((a, b) => ipOrder(a.ip) - ipOrder(b.ip));
  const addresses = net.addresses ?? {};
  const ips = scannable && !("error" in cidr) ? usableIps(cidr) : [];
  const ipSet = new Set(ips);
  const used = usedAddresses(net);
  const remaining = ips.filter((ip) => !used.has(ip));
  const isScanning = scanning === net.id;
  const scanInside = leaf
    ? []
    : leafDescendants(net, nets).filter((row) => {
        const parsed = parseCidr(row.cidr);
        return !lockedIds.has(row.id) && !("error" in parsed) && canScan(parsed);
      });

  const hostOf = new Map(hosts.map((host) => [host.ip, host]));
  const vendorOf = useVendors(hosts.map((host) => host.mac));
  const changes = net.changes ?? null;
  const appeared = new Set(changes?.appeared ?? []);
  const disappeared = new Set(changes?.disappeared ?? []);

  // Every address we know something about: ones that answered, plus ones with a note or a reservation.
  const knownIps = [...new Set([...hosts.map((host) => host.ip), ...Object.keys(addresses)])];
  const needle = query.trim().toLowerCase();
  const hexNeedle = needle.replace(/[^0-9a-f]/g, "");
  const matches = (ip: string) => {
    if (!needle || ip.includes(needle)) return true;
    const host = hostOf.get(ip);
    if (host?.hostname?.toLowerCase().includes(needle)) return true;
    if (addresses[ip]?.note?.toLowerCase().includes(needle)) return true;
    // A MAC typed in any format (aa:bb…, aabb.cc…, AA-BB…) finds it: only the hex digits are compared.
    const looksLikeMac =
      hexNeedle.length >= 4 && /^[0-9a-f:.-]+$/.test(needle) && !/^\d+(\.\d+)*\.?$/.test(needle);
    return (
      looksLikeMac &&
      Boolean(
        host?.mac
          ?.toLowerCase()
          .replace(/[^0-9a-f]/g, "")
          .includes(hexNeedle),
      )
    );
  };
  const rowIps = knownIps
    .filter((ip) => !upOnly || hostOf.get(ip)?.status === "up")
    .filter(matches)
    .sort((a, b) => ipOrder(a) - ipOrder(b));
  const selected = selectedIp && ipSet.has(selectedIp) ? selectedIp : null;

  async function saveFlags(ip: string, flags: { reserved: boolean; critical: boolean }) {
    setSavingIp(ip);
    setRowError(null);
    try {
      await onSaveAddress(ip, addresses[ip]?.note ?? "", flags.reserved, flags.critical);
    } catch (err) {
      setRowError(friendlyError(err, `Could not save ${ip}.`));
    } finally {
      setSavingIp(null);
    }
  }

  useEffect(() => {
    if (selected)
      document
        .getElementById("address-inspector")
        ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selected]);

  return (
    <Panel
      title={
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-mono text-base font-semibold">{net.cidr}</span>
          {net.name ? <span className="font-normal text-muted">{net.name}</span> : null}
          {net.vlan ? <Badge variant="accent">VLAN {net.vlan}</Badge> : null}
          {locked ? (
            <Badge className="gap-1 bg-down/10 text-down">
              <Lock className="size-3" aria-hidden="true" /> Over limit · read-only
            </Badge>
          ) : null}
        </span>
      }
      actions={
        confirming ? (
          <>
            <span className="text-sm text-muted">
              Delete {net.cidr}, with its notes and reservations?
            </span>
            <Button type="button" size="sm" variant="destructive" onClick={onDelete}>
              Delete
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setConfirming(false)}
            >
              Keep
            </Button>
          </>
        ) : (
          <>
            {scannable && !locked && mayScan ? (
              <Button type="button" size="sm" disabled={busy} onClick={onScan}>
                <Radar aria-hidden="true" />
                {isScanning ? "Scanning…" : net.scannedAt ? "Scan again" : "Scan"}
              </Button>
            ) : null}
            {isScanning ? (
              <Button type="button" size="sm" variant="secondary" onClick={onCancelScan}>
                Cancel
              </Button>
            ) : null}
            {scanInside.length > 0 && mayScan ? (
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => onScanInside(scanInside.map((row) => row.id))}
              >
                <Radar aria-hidden="true" />
                Scan all inside ({scanInside.length})
              </Button>
            ) : null}
            {canSplit ? (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => onFinding(!finding)}
                aria-expanded={finding}
              >
                <SearchCheck aria-hidden="true" />
                Find free subnet
              </Button>
            ) : null}
            {canEdit ? (
              <>
                {!locked ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => onEdit(!editing)}
                  >
                    <Pencil aria-hidden="true" />
                    {editing ? "Close" : "Edit"}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setConfirming(true)}
                  aria-label={`Delete ${net.cidr}`}
                  title="Delete"
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </>
            ) : null}
          </>
        )
      }
    >
      {editing && !locked ? (
        <EditForm net={net} nets={nets} onSave={onSave} onCancel={() => onEdit(false)} />
      ) : null}
      {finding && canSplit ? (
        <FreeFinder net={net} nets={nets} onAdd={onAddSubnet} onClose={() => onFinding(false)} />
      ) : null}

      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-border bg-border sm:grid-cols-4">
        <Stat label="Used" value={fmt(counts.used)} />
        <Stat label="Free" value={fmt(free)} />
        <Stat label="Total" value={fmt(counts.total)} />
        {leaf ? (
          <Stat
            label="Last scan"
            value={net.scannedAt ? formatWhen(net.scannedAt) : "Never"}
            small
          />
        ) : (
          <Stat label="Networks inside" value={String(children.length)} />
        )}
      </div>
      <div className="mt-3 flex items-center gap-3">
        <UsageBar percent={percent} />
        <span className="shrink-0 text-xs tabular-nums text-muted">
          {formatPercent(percent)} used
        </span>
      </div>
      {!leaf ? (
        <p className="mt-2 text-xs text-muted">
          Used counts the addresses assigned to the networks inside.
        </p>
      ) : null}

      {leaf && changes ? (
        <div className="mt-4 rounded-md border border-border bg-raised/50 px-3.5 py-3 text-sm">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
            <span className="font-medium text-fg">
              Since the previous scan ({timeAgo(changes.since)})
            </span>
            {changes.appeared.length === 0 && changes.disappeared.length === 0 ? (
              <span className="text-muted">No changes</span>
            ) : (
              <>
                <Tally kind="up" count={changes.appeared.length}>
                  New
                </Tally>
                <Tally kind="down" count={changes.disappeared.length}>
                  Went down
                </Tally>
              </>
            )}
          </div>
          {changes.appeared.length + changes.disappeared.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {[
                ...changes.appeared.map((ip) => ({ ip, up: true })),
                ...changes.disappeared.map((ip) => ({ ip, up: false })),
              ]
                .slice(0, 24)
                .map(({ ip, up }) => (
                  <button
                    key={`${up}-${ip}`}
                    type="button"
                    onClick={() => setSelectedIp(ip)}
                    className={cn(
                      "rounded bg-surface px-1.5 py-0.5 font-mono text-xs ring-1 ring-inset ring-border hover:ring-border-strong",
                      up ? "text-up" : "text-down",
                    )}
                  >
                    {up ? "+" : "−"} {ip}
                  </button>
                ))}
              {changes.appeared.length + changes.disappeared.length > 24 ? (
                <span className="px-1 text-xs text-muted">
                  and {changes.appeared.length + changes.disappeared.length - 24} more
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {!leaf ? (
        <section className="mt-6">
          <h3 className="mb-2 text-sm font-semibold text-fg">Networks inside</h3>
          <div className={cn(tableWrap, "rounded-md border border-border")}>
            <table className="w-full text-left text-sm">
              <thead className={cn(tableHead, "bg-raised/60")}>
                <tr>
                  <th className={th}>Network</th>
                  <th className={th}>Name</th>
                  <th className={th}>VLAN</th>
                  <th className={th}>Used</th>
                </tr>
              </thead>
              <tbody>
                {children.map((child) => {
                  const childCounts = rollup(child, nets);
                  return (
                    <tr key={child.id} className={tr}>
                      <td className={td}>
                        <button
                          type="button"
                          className="font-mono font-medium text-accent hover:underline"
                          onClick={() => onSelect(child.id)}
                        >
                          {child.cidr}
                        </button>
                      </td>
                      <td className={cn(td, "text-fg")}>{child.name || "—"}</td>
                      <td className={cn(td, "font-mono text-muted")}>{child.vlan || "—"}</td>
                      <td className={td}>
                        <div className="flex items-center gap-3">
                          <div className="w-24">
                            <UsageBar percent={usedPercent(childCounts)} small />
                          </div>
                          <span className="text-xs tabular-nums text-muted">
                            {fmt(childCounts.used)} of {fmt(childCounts.total)}
                          </span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {leaf && !scannable ? (
        <p className="mt-6 rounded-md bg-raised px-3 py-2.5 text-sm text-muted">
          This network is too large to scan (the limit is 4,096 addresses). Add smaller networks
          inside it to track which addresses are in use.
        </p>
      ) : null}

      {scannable ? (
        <>
          <section className="mt-6">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
              <h3 className="text-sm font-semibold text-fg">Address map</h3>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-2.5 rounded-[3px] bg-up-led" aria-hidden="true" /> Up
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-2.5 rounded-[3px] bg-down-led" aria-hidden="true" /> Down
                  (answered before)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="size-2.5 rounded-[3px] bg-accent/40 ring-1 ring-inset ring-accent"
                    aria-hidden="true"
                  />{" "}
                  Reserved
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="size-2.5 rounded-[3px] bg-surface ring-1 ring-inset ring-border-strong"
                    aria-hidden="true"
                  />{" "}
                  Free
                </span>
              </div>
            </div>
            {locked ? (
              <p className="mb-2.5 text-sm text-muted">
                This subnet is over the license limit, so it is not scanned and its notes cannot be
                changed.
              </p>
            ) : !net.scannedAt ? (
              <p className="mb-2.5 text-sm text-muted">
                Not scanned yet. Press Scan to see which of its {fmt(ips.length)} addresses answer.
                You can already reserve addresses or add notes.
              </p>
            ) : null}
            <AddressMap
              ips={ips}
              hosts={hosts}
              addresses={addresses}
              selected={selected}
              onSelect={setSelectedIp}
              vendorOf={vendorOf}
            />
            {selected ? (
              <AddressInspector
                key={`${selected}:${addresses[selected]?.reserved}:${addresses[selected]?.critical}`}
                ip={selected}
                host={hostOf.get(selected)}
                entry={addresses[selected]}
                vendor={vendorOf(hostOf.get(selected)?.mac)}
                isNew={appeared.has(selected)}
                wentDown={disappeared.has(selected)}
                readOnly={locked}
                onSave={(note, reserved, critical) =>
                  onSaveAddress(selected, note, reserved, critical)
                }
                onClose={() => setSelectedIp(undefined)}
              />
            ) : null}
          </section>

          <section className="mt-6">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-fg">Addresses</h3>
              <div className="flex flex-wrap items-center gap-3">
                {knownIps.length > 0 ? (
                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-faint"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") setQuery("");
                      }}
                      placeholder="Search for an address in this network"
                      aria-label={`Search for an address in ${net.cidr}: IP, hostname, MAC or note`}
                      title="IP, hostname, MAC or note"
                      spellCheck={false}
                      className="h-8 w-56 rounded-md border border-border-strong bg-surface pl-7 pr-7 font-mono text-xs text-fg placeholder:font-sans placeholder:text-faint [&::-webkit-search-cancel-button]:hidden"
                    />
                    {query ? (
                      <button
                        type="button"
                        onClick={() => setQuery("")}
                        aria-label="Clear the search"
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-faint hover:text-fg"
                      >
                        <X className="size-3.5" aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {net.scannedAt ? (
                  <label className="flex items-center gap-2 text-sm text-muted">
                    <input
                      type="checkbox"
                      checked={upOnly}
                      onChange={(event) => setUpOnly(event.target.checked)}
                      className="size-4"
                    />
                    Up only
                  </label>
                ) : null}
                {knownIps.length > 0 ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      downloadText(
                        `ipam-${net.cidr.replace("/", "-")}-addresses-${today()}.csv`,
                        hostsToCsv(net),
                        "text/csv",
                      )
                    }
                  >
                    <Download aria-hidden="true" />
                    Export CSV
                  </Button>
                ) : null}
              </div>
            </div>
            {rowIps.length === 0 && knownIps.length > 0 && (needle || upOnly) ? (
              <p className="text-sm text-muted">
                {needle ? (
                  <>
                    No address in {net.cidr} matches{" "}
                    <span className="font-mono text-fg">{query.trim()}</span>
                    {upOnly ? " among the ones that are up" : ""}.
                  </>
                ) : (
                  "Nothing is up right now."
                )}
              </p>
            ) : rowIps.length === 0 ? (
              <p className="text-sm text-muted">
                {net.scannedAt
                  ? `Nothing answered the last scan. ${fmt(remaining.length)} addresses are free.`
                  : "Nothing is listed yet."}
              </p>
            ) : (
              <div className={cn(tableWrap, "rounded-md border border-border")}>
                <table className="w-full text-left text-sm">
                  <thead className={cn(tableHead, "bg-raised/60")}>
                    <tr>
                      <th className={th}>#</th>
                      <th className={th}>IP</th>
                      <th className={th}>Status</th>
                      <th className={th}>Hostname</th>
                      <th className={th}>MAC</th>
                      <th className={th}>Last seen</th>
                      <th className={th}>Note</th>
                      <th className={cn(th, "text-center")}>Reserved</th>
                      <th
                        className={cn(th, "text-center")}
                        title="Checked on its own, with a Teams or Slack alert when it goes down (IPAM → Advanced settings → Critical devices)."
                      >
                        Critical
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rowIps.map((ip, index) => {
                      const host = hostOf.get(ip);
                      const entry = addresses[ip];
                      const lastUp = host
                        ? (host.lastUpAt ?? (host.status === "up" ? host.seenAt : null))
                        : null;
                      return (
                        <tr
                          key={ip}
                          className={cn(
                            tr,
                            selected === ip && "bg-accent-soft hover:bg-accent-soft",
                          )}
                        >
                          <td className={cn(td, "tabular-nums text-muted")}>{index + 1}</td>
                          <td className={td}>
                            <button
                              type="button"
                              className="font-mono text-fg hover:text-accent hover:underline"
                              onClick={() => setSelectedIp(ip)}
                            >
                              {ip}
                            </button>
                            {appeared.has(ip) ? (
                              <span className="ml-2 text-xs font-medium text-up">New</span>
                            ) : null}
                          </td>
                          <td className={td}>
                            <div className="flex flex-wrap items-center gap-2">
                              {host ? (
                                host.status === "up" ? (
                                  <Status kind="up">
                                    {host.foundBy && host.foundBy !== "ICMP"
                                      ? `Up · ${host.foundBy}`
                                      : "Up"}
                                  </Status>
                                ) : (
                                  <Status kind="down">Down</Status>
                                )
                              ) : null}
                              {entry?.reserved ? <Badge variant="accent">Reserved</Badge> : null}
                              {disappeared.has(ip) ? (
                                <span className="text-xs text-muted">went down</span>
                              ) : null}
                            </div>
                          </td>
                          <td className={cn(td, "text-fg")}>{host?.hostname || "—"}</td>
                          <td className={td}>
                            {host?.mac ? (
                              <>
                                <span className="font-mono text-[13px] text-muted">{host.mac}</span>
                                {vendorOf(host.mac) ? (
                                  <span className="block text-xs text-muted">
                                    {vendorOf(host.mac)}
                                  </span>
                                ) : null}
                              </>
                            ) : (
                              <span className="text-muted">—</span>
                            )}
                          </td>
                          <td
                            className={cn(td, "whitespace-nowrap text-muted")}
                            title={lastUp ?? undefined}
                          >
                            {host ? (lastUp ? timeAgo(lastUp) : "never") : "—"}
                          </td>
                          <td
                            className={cn(td, "max-w-48 truncate text-fg")}
                            title={entry?.note || undefined}
                          >
                            {entry?.note || <span className="text-muted">—</span>}
                          </td>
                          <td className={cn(td, "text-center")}>
                            <input
                              type="checkbox"
                              className="size-4 align-middle"
                              aria-label={`Reserve ${ip}`}
                              checked={Boolean(entry?.reserved)}
                              disabled={!mayScan || locked || savingIp === ip}
                              onChange={(event) =>
                                void saveFlags(ip, {
                                  reserved: event.target.checked,
                                  critical: Boolean(entry?.critical),
                                })
                              }
                            />
                          </td>
                          <td
                            className={cn(td, "text-center")}
                            title={
                              !advanced && !entry?.critical
                                ? `Critical devices need a ${planFor(FEATURES.advanced)} license.`
                                : undefined
                            }
                          >
                            <input
                              type="checkbox"
                              className="size-4 align-middle"
                              aria-label={`Mark ${ip} critical`}
                              checked={Boolean(entry?.critical)}
                              disabled={
                                !mayScan ||
                                locked ||
                                savingIp === ip ||
                                (!advanced && !entry?.critical)
                              }
                              onChange={(event) =>
                                void saveFlags(ip, {
                                  reserved: Boolean(entry?.reserved),
                                  critical: event.target.checked,
                                })
                              }
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {rowError ? <p className="mt-2 text-sm text-down">{rowError}</p> : null}
            <p className="mt-2 text-xs leading-relaxed text-muted">
              Hostname needs a reverse DNS record. MAC only shows for a device on the same local
              network as the PortBee server.
            </p>
          </section>

          <FreeAddresses
            key={net.id}
            ips={remaining}
            cidr={net.cidr}
            selected={selected}
            onSelect={setSelectedIp}
          />
        </>
      ) : null}
    </Panel>
  );
}
