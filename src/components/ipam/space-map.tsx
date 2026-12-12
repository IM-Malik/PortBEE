import { ChevronRight, Lock, Search } from "lucide-react";
import { useMemo, useState, type KeyboardEvent } from "react";
import { Input } from "@/components/ui/input";
import { parseCidr } from "@/lib/ipam/cidr";
import { fmt, formatPercent } from "@/lib/ipam/format";
import { rollup, usedPercent } from "@/lib/ipam/stats";
import {
  pathTo,
  scaleMarks,
  shortCount,
  stripRows,
  type StripFree,
  type StripNet,
  type StripRow,
} from "@/lib/ipam/strips";
import type { IpamNet } from "@/lib/ipam/types";
import { ipToInt } from "@/lib/subnet/parse";
import { cn } from "@/lib/utils";

const hatch =
  "bg-[repeating-linear-gradient(135deg,var(--color-bg)_0_6px,var(--color-raised)_6px_12px)]";

const tone = (percent: number) =>
  percent >= 90 ? "bg-down-led" : percent >= 70 ? "bg-idle-led" : "bg-up-led";

/**
 * IPAM as horizontal rows: the top-level networks, then what is inside each network on the way
 * to the selected one, in address order, with the free space between subnets shown.
 */
export function SpaceMap({
  nets,
  lockedIds,
  selectedId,
  onSelect,
  onPickFree,
  canAdd,
}: {
  nets: IpamNet[];
  /** Subnets over the license limit, shown with a lock. */
  lockedIds: Set<string>;
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Called with the suggested CIDR when a free block is clicked. */
  onPickFree: (cidr: string) => void;
  canAdd: boolean;
}) {
  const rows = useMemo(() => stripRows(selectedId, nets), [selectedId, nets]);
  const path = useMemo(() => pathTo(selectedId, nets), [selectedId, nets]);
  const onPath = new Set(path.map((net) => net.id));
  const scaleRow = rows.length > 1 ? rows[rows.length - 1] : null;

  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav
          aria-label="Where you are"
          className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm"
        >
          <span className="text-muted">All networks</span>
          {path.map((net, index) => (
            <span key={net.id} className="flex items-center gap-1.5">
              <ChevronRight className="size-3.5 text-faint" aria-hidden="true" />
              {index === path.length - 1 ? (
                <span className="font-semibold text-fg" aria-current="location">
                  {net.name || "Unnamed"} <span className="font-mono text-xs">{net.cidr}</span>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => onSelect(net.id)}
                  className="rounded text-accent hover:underline"
                >
                  {net.name || "Unnamed"} <span className="font-mono text-xs">{net.cidr}</span>
                </button>
              )}
            </span>
          ))}
        </nav>
        <Finder nets={nets} onSelect={onSelect} />
      </div>

      {rows.map((row, index) => (
        <div
          key={row.parent?.id ?? "top"}
          className="grid grid-cols-[minmax(0,1fr)] gap-1.5 sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:gap-3"
        >
          <div className="flex items-baseline gap-2 sm:flex-col sm:justify-center sm:gap-0.5 sm:border-r-2 sm:border-border sm:pr-2.5">
            <span className="text-[11px] font-medium uppercase tracking-wider text-muted">
              {index === 0 ? "Networks" : "Inside"}
            </span>
            <span className="truncate font-mono text-xs text-fg">
              {row.parent ? row.parent.cidr : `${fmt(row.items.length)} total`}
            </span>
          </div>
          <div
            role="group"
            aria-label={row.parent ? `Inside ${row.parent.cidr}` : "Top-level networks"}
            className="flex gap-1 overflow-x-auto pb-1"
            onKeyDown={moveFocus}
          >
            {row.items.map((item) =>
              item.kind === "net" ? (
                <NetBlock
                  key={item.net.id}
                  item={item}
                  nets={nets}
                  locked={lockedIds.has(item.net.id)}
                  selected={item.net.id === selectedId}
                  inPath={onPath.has(item.net.id)}
                  onSelect={() => onSelect(item.net.id)}
                />
              ) : (
                <FreeBlock
                  key={`free-${item.start}`}
                  item={item}
                  canAdd={canAdd}
                  onPick={onPickFree}
                />
              ),
            )}
          </div>
        </div>
      ))}

      {scaleRow ? <ScaleBar row={scaleRow} selectedId={selectedId} /> : null}
    </div>
  );
}

/** Left and right arrows move between the blocks of one row. */
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
  const buttons = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
  );
  const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
  if (at < 0) return;
  const next = buttons[at + (event.key === "ArrowRight" ? 1 : -1)];
  if (next) {
    event.preventDefault();
    next.focus();
    next.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

function NetBlock({
  item,
  nets,
  locked,
  selected,
  inPath,
  onSelect,
}: {
  item: StripNet;
  nets: IpamNet[];
  locked: boolean;
  selected: boolean;
  inPath: boolean;
  onSelect: () => void;
}) {
  const { net } = item;
  const percent = usedPercent(rollup(net, nets));
  const inside = nets.filter((row) => row.parentId === net.id).length;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected ? "true" : undefined}
      aria-label={`${net.name || "Unnamed"} ${net.cidr}${net.vlan ? `, VLAN ${net.vlan}` : ""}, ${formatPercent(percent)} used${inside ? `, ${inside} inside` : ""}${locked ? ", over the license limit, read-only" : ""}`}
      style={{ flexGrow: item.weight }}
      title={net.name ? `${net.name} · ${net.cidr}` : net.cidr}
      className={cn(
        "pn-strip flex min-w-44 shrink-0 basis-0 flex-col gap-1.5 rounded-lg border px-3 py-2.5 text-left transition-colors",
        selected
          ? "border-accent bg-accent-soft ring-1 ring-accent"
          : inPath
            ? "border-accent bg-accent-soft/50"
            : "border-border-strong bg-surface hover:bg-raised",
      )}
    >
      {/* The name gets the whole first line and wraps to a second one rather than being cut off. */}
      <span className="pn-strip-name flex min-w-0 items-start gap-1 text-sm font-semibold leading-snug text-fg">
        {locked ? <Lock className="mt-0.5 size-3 shrink-0 text-down" aria-hidden="true" /> : null}
        <span className={cn("line-clamp-2 break-words", !net.name && "font-normal text-muted")}>
          {net.name || "Unnamed"}
        </span>
      </span>
      <span className="flex items-baseline justify-between gap-2">
        <span className="truncate font-mono text-xs text-fg">{net.cidr}</span>
        <span className="shrink-0 text-[11px] tabular-nums text-muted">
          {formatPercent(percent)}
        </span>
      </span>
      <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        {net.vlan ? (
          <span className="pn-badge-accent rounded bg-accent-soft px-1.5 py-0.5 text-[11px] font-semibold text-accent">
            VLAN {net.vlan}
          </span>
        ) : (
          <span className="text-[11px] text-muted">No VLAN</span>
        )}
        {inside ? (
          <span className="text-[11px] font-medium text-accent">{inside} inside ›</span>
        ) : null}
      </span>
      <span
        className="mt-auto block h-1.5 overflow-hidden rounded-full bg-raised"
        aria-hidden="true"
      >
        <span
          className={cn("block h-full rounded-full", tone(percent))}
          style={{ width: `${percent > 0 ? Math.max(percent, 2) : 0}%` }}
        />
      </span>
    </button>
  );
}

function FreeBlock({
  item,
  canAdd,
  onPick,
}: {
  item: StripFree;
  canAdd: boolean;
  onPick: (cidr: string) => void;
}) {
  const body = (
    <>
      <span className="text-xs font-semibold text-muted">Free</span>
      <span className="truncate font-mono text-[11px] text-muted">from {item.first}</span>
      <span className="truncate text-[11px] text-muted">{shortCount(item.size)} addresses</span>
    </>
  );
  const className = cn(
    "pn-strip-free flex min-w-24 shrink-0 basis-0 flex-col justify-center gap-0.5 rounded-lg border border-dashed border-border-strong px-2.5 py-2 text-left",
    hatch,
  );
  if (!canAdd || !item.suggest) {
    return (
      <div
        style={{ flexGrow: item.weight }}
        className={className}
        title={`${item.first} – ${item.last} is free`}
      >
        {body}
      </div>
    );
  }
  return (
    <button
      type="button"
      style={{ flexGrow: item.weight }}
      className={cn(className, "hover:border-accent")}
      onClick={() => onPick(item.suggest!)}
      title={`${item.first} – ${item.last} is free. Click to add ${item.suggest}.`}
      aria-label={`Free space ${item.first} to ${item.last}, ${fmt(item.size)} addresses. Add ${item.suggest}`}
    >
      {body}
    </button>
  );
}

/** Where the subnets really sit inside the parent, drawn to scale. */
function ScaleBar({ row, selectedId }: { row: StripRow; selectedId: string | null }) {
  const parent = row.parentCidr;
  if (!parent) return null;
  const marks = scaleMarks(row);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const n = f === 1 ? parent.end : parent.start + Math.round(parent.size * f);
    return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
  });
  const used = marks.reduce((sum, mark) => sum + mark.width, 0);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5 sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:gap-3">
      <span className="text-[11px] font-medium uppercase tracking-wider text-muted sm:self-start sm:border-r-2 sm:border-border sm:pr-2.5">
        To scale
      </span>
      <div className="flex flex-col gap-1">
        <div
          role="img"
          aria-label={`Inside ${row.parent?.cidr}, drawn to scale: ${formatPercent(used)} is given to subnets.`}
          className={cn("relative h-3.5 overflow-hidden rounded", hatch)}
        >
          {marks.map((mark) => (
            <span
              key={mark.id}
              className={cn(
                "absolute inset-y-0",
                mark.id === selectedId ? "bg-accent" : "bg-muted",
              )}
              style={{ left: `${mark.left}%`, width: `max(3px, ${mark.width}%)` }}
            />
          ))}
        </div>
        <div className="flex justify-between gap-2 font-mono text-[11px] text-muted">
          {ticks.map((tick, index) => (
            <span
              key={index}
              className={index === 1 || index === 3 ? "hidden md:inline" : undefined}
            >
              {tick}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Jump to any network by CIDR, name, VLAN or an address inside it. */
function Finder({ nets, onSelect }: { nets: IpamNet[]; onSelect: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const ip = /^\d{1,3}(\.\d{1,3}){3}$/.test(q) ? ipToInt(q) : null;
    const hits = nets.filter((net) => {
      if (ip !== null) {
        const cidr = parseCidr(net.cidr);
        return !("error" in cidr) && ip >= cidr.start && ip <= cidr.end;
      }
      return (
        net.cidr.toLowerCase().includes(q) ||
        net.name.toLowerCase().includes(q) ||
        net.vlan.toLowerCase() === q.replace(/^vlan\s*/, "")
      );
    });
    // For an address, the smallest network holding it first.
    if (ip !== null)
      hits.sort(
        (a, b) =>
          (parseCidr(b.cidr) as { prefix: number }).prefix -
          (parseCidr(a.cidr) as { prefix: number }).prefix,
      );
    return hits.slice(0, 8);
  }, [query, nets]);

  return (
    <div className="relative w-full sm:w-72">
      <Search
        className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted"
        aria-hidden="true"
      />
      <Input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && matches[0]) {
            onSelect(matches[0].id);
            setQuery("");
          }
          if (event.key === "Escape") setQuery("");
        }}
        placeholder="Search networks, VLANs or IPs…"
        aria-label="Search for a subnet, VLAN or IP address"
        spellCheck={false}
        className="pl-8"
      />
      {query.trim() ? (
        <div className="absolute top-full right-0 left-0 z-20 mt-1 rounded-lg border border-border-strong bg-surface p-1 shadow-lg">
          {matches.length === 0 ? (
            <p className="px-2.5 py-2 text-sm text-muted">No network matches.</p>
          ) : (
            matches.map((net) => (
              <button
                key={net.id}
                type="button"
                onClick={() => {
                  onSelect(net.id);
                  setQuery("");
                }}
                className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-raised"
              >
                <span className="font-mono text-[13px] text-fg">{net.cidr}</span>
                <span className="truncate text-xs text-muted">
                  {net.name || "Unnamed"}
                  {net.vlan ? ` · VLAN ${net.vlan}` : ""}
                </span>
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
