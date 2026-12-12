import { X } from "lucide-react";
import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/panel";
import { Status } from "@/components/ui/status";
import { timeAgo } from "@/lib/ipam/time";
import type { IpamAddress, IpamHost } from "@/lib/ipam/types";
import { cn } from "@/lib/utils";
import { useCan } from "@/lib/users/me";
import { FEATURES, planFor } from "@/lib/edition";
import { useAdvanced } from "@/lib/license/use-advanced";

type MapHover = { ip: string; x: number; y: number; below: boolean };

/** Where to show the tooltip for a cell: above it, or below when it is near the top of the screen. */
function placeTooltip(cell: HTMLElement): Omit<MapHover, "ip"> {
  const rect = cell.getBoundingClientRect();
  const below = rect.top < 150;
  return {
    x: Math.min(Math.max(rect.left + rect.width / 2, 140), window.innerWidth - 140),
    y: below ? rect.bottom + 8 : rect.top - 8,
    below,
  };
}

const NOTE_DOT =
  "relative after:absolute after:inset-[30%] after:rounded-full after:bg-fg/45 after:content-['']";

/** What a square says to a screen reader: its address and state. */
function cellLabel(ip: string, host: IpamHost | undefined, entry: IpamAddress | undefined): string {
  const state =
    host?.status === "up"
      ? "up"
      : host?.status === "down"
        ? "down, answered before"
        : entry?.reserved
          ? "reserved"
          : "free";
  return [
    ip,
    state,
    host?.status === "up" && entry?.reserved ? "reserved" : null,
    entry?.critical ? "critical" : null,
    entry?.note ? "has a note" : null,
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * One small cell per usable address, lit like a port LED when the address answers.
 * Hover a cell to see its address. Click it to open its details.
 */
export function AddressMap({
  ips,
  hosts,
  addresses,
  selected,
  onSelect,
  vendorOf,
}: {
  ips: string[];
  hosts: IpamHost[];
  addresses: Record<string, IpamAddress>;
  selected: string | null;
  onSelect: (ip: string) => void;
  vendorOf: (mac: string | null | undefined) => string | null | undefined;
}) {
  const [hover, setHover] = useState<MapHover | null>(null);
  // One Tab stop for the whole map: the arrow keys move between squares (a /22 has a thousand).
  const [focusIp, setFocusIp] = useState<string | null>(null);
  const stop =
    focusIp && ips.includes(focusIp)
      ? focusIp
      : selected && ips.includes(selected)
        ? selected
        : ips[0];
  const byIp = useMemo(() => new Map(hosts.map((host) => [host.ip, host])), [hosts]);
  const up = hosts.filter((host) => host.status === "up").length;

  // The cells never re-render when the pointer moves; only the tooltip does.
  const cells = useMemo(
    () =>
      ips.map((ip) => {
        const host = byIp.get(ip);
        const entry = addresses[ip];
        const reserved = Boolean(entry?.reserved);
        return (
          <button
            type="button"
            key={ip}
            data-ip={ip}
            tabIndex={ip === stop ? 0 : -1}
            aria-label={cellLabel(ip, host, entry)}
            aria-pressed={selected === ip}
            className={cn(
              "size-6 cursor-pointer rounded-[3px] focus-visible:outline-offset-1 md:size-4 hover:outline hover:outline-2 hover:outline-offset-1 hover:outline-accent",
              host?.status === "up" && "bg-up-led",
              host?.status === "down" && "bg-down-led",
              reserved && host?.status !== "up" && "bg-accent/40 ring-1 ring-inset ring-accent",
              reserved && host?.status === "up" && "ring-2 ring-inset ring-accent",
              !host && !reserved && "bg-surface ring-1 ring-inset ring-border-strong",
              entry?.note && NOTE_DOT,
              selected === ip && "outline outline-2 outline-offset-1 outline-fg",
            )}
          />
        );
      }),
    [ips, byIp, addresses, selected, stop],
  );

  function cellOf(event: React.SyntheticEvent): HTMLElement | null {
    return (event.target as HTMLElement).closest<HTMLElement>("[data-ip]");
  }

  const hovered = hover ? byIp.get(hover.ip) : undefined;
  const hoveredEntry = hover ? addresses[hover.ip] : undefined;

  return (
    <div>
      <div
        className="flex max-h-72 flex-wrap gap-[3px] overflow-y-auto rounded-md border border-border bg-raised/40 p-3"
        role="group"
        aria-label={`Address map: ${ips.length} addresses, ${up} up`}
        onMouseOver={(event) => {
          const cell = cellOf(event);
          const ip = cell?.dataset.ip;
          if (!cell || !ip) return;
          setHover((previous) => (previous?.ip === ip ? previous : { ip, ...placeTooltip(cell) }));
        }}
        onMouseLeave={() => setHover(null)}
        onScroll={() => setHover(null)}
        onClick={(event) => {
          const ip = cellOf(event)?.dataset.ip;
          if (ip) onSelect(ip);
        }}
        onFocus={(event) => {
          const cell = cellOf(event);
          const ip = cell?.dataset.ip;
          if (!cell || !ip) return;
          setFocusIp(ip);
          if (cell.matches(":focus-visible")) setHover({ ip, ...placeTooltip(cell) });
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHover(null);
        }}
        onKeyDown={(event) => {
          const cell = cellOf(event);
          if (!cell) return;
          const all = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-ip]")];
          const at = all.indexOf(cell);
          // Squares per row, from the layout (it wraps with the width).
          const perRow = Math.max(
            1,
            all.findIndex((other) => other.offsetTop !== all[0].offsetTop) === -1
              ? all.length
              : all.findIndex((other) => other.offsetTop !== all[0].offsetTop),
          );
          const to =
            event.key === "ArrowRight"
              ? at + 1
              : event.key === "ArrowLeft"
                ? at - 1
                : event.key === "ArrowDown"
                  ? at + perRow
                  : event.key === "ArrowUp"
                    ? at - perRow
                    : event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? all.length - 1
                        : event.key === "Escape"
                          ? -2
                          : null;
          if (to === null) return;
          event.preventDefault();
          if (to === -2) {
            setHover(null);
            return;
          }
          all[Math.min(Math.max(to, 0), all.length - 1)].focus();
        }}
      >
        {cells}
      </div>
      <p className="mt-2 text-xs text-muted">
        Hover a square to see its address. Click it for details, a note, or to reserve it. With the
        keyboard: Tab into the map, then the arrow keys, and Enter.
      </p>

      {hover ? (
        <div
          role="tooltip"
          className="pointer-events-none fixed z-50 w-max max-w-64 rounded-md border border-border-strong bg-surface px-3 py-2 shadow-lg"
          style={{
            left: hover.x,
            top: hover.y,
            transform: `translate(-50%, ${hover.below ? "0" : "-100%"})`,
          }}
        >
          <p className="font-mono text-sm font-semibold text-fg">{hover.ip}</p>
          <div className="mt-1">
            {hovered ? (
              hovered.status === "up" ? (
                <Status kind="up">Up</Status>
              ) : (
                <Status kind="down">Down · answered before</Status>
              )
            ) : hoveredEntry?.reserved ? (
              <Status kind="idle">Reserved</Status>
            ) : (
              <Status kind="off">Free</Status>
            )}
          </div>
          {hoveredEntry?.reserved && hovered ? (
            <p className="mt-1 text-xs font-medium text-accent">Reserved</p>
          ) : null}
          {hovered?.hostname ? <p className="mt-1 text-xs text-muted">{hovered.hostname}</p> : null}
          {hovered?.mac ? (
            <p className="font-mono text-xs text-muted">
              {hovered.mac}
              {vendorOf(hovered.mac) ? (
                <span className="font-sans"> · {vendorOf(hovered.mac)}</span>
              ) : null}
            </p>
          ) : null}
          {hoveredEntry?.note ? <p className="mt-1 text-xs text-fg">{hoveredEntry.note}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Details for one address, with a note and the reserved and critical flags that can be saved. */
export function AddressInspector({
  ip,
  host,
  entry,
  vendor,
  isNew,
  wentDown,
  readOnly = false,
  onSave,
  onClose,
}: {
  ip: string;
  host: IpamHost | undefined;
  entry: IpamAddress | undefined;
  vendor: string | null | undefined;
  isNew: boolean;
  wentDown: boolean;
  /** The subnet is over the license limit: notes are shown but cannot be changed. */
  readOnly?: boolean;
  onSave: (note: string, reserved: boolean, critical: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const [note, setNote] = useState(entry?.note ?? "");
  const [reserved, setReserved] = useState(entry?.reserved ?? false);
  const [critical, setCritical] = useState(entry?.critical ?? false);
  // Critical devices are part of Advanced settings (Pro and Enterprise). Without them the box can
  // still be unticked, to stop a device's alerts.
  const advanced = useAdvanced();
  const mayTickCritical = advanced || Boolean(entry?.critical);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  // Read-only accounts see the note but cannot change it.
  // Filling in or reserving an address is day-to-day work: IPAM at Use.
  const canEdit = useCan("ipam", "use") && !readOnly;
  const dirty =
    note.trim() !== (entry?.note ?? "") ||
    reserved !== (entry?.reserved ?? false) ||
    critical !== (entry?.critical ?? false);

  async function save() {
    setState("saving");
    try {
      await onSave(note.trim(), reserved, critical);
      setState("saved");
      window.setTimeout(() => setState("idle"), 1500);
    } catch {
      setState("error");
    }
  }

  const lastUp = host ? (host.lastUpAt ?? (host.status === "up" ? host.seenAt : null)) : null;

  return (
    <div
      id="address-inspector"
      className="mt-3 rounded-md border border-border-strong bg-surface p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-1">
            <span className="font-mono text-base font-semibold text-fg">{ip}</span>
            <CopyButton value={ip} label="Copy address" />
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
            {host ? (
              host.status === "up" ? (
                <Status kind="up">{host.foundBy ? `Up · found by ${host.foundBy}` : "Up"}</Status>
              ) : (
                <Status kind="down">Down</Status>
              )
            ) : entry?.reserved ? (
              <Status kind="idle">Reserved</Status>
            ) : (
              <Status kind="off">Free: nothing has answered here</Status>
            )}
            {entry?.critical ? <Badge variant="accent">Critical</Badge> : null}
            {isNew ? (
              <span className="text-xs font-medium text-up">New since the previous scan</span>
            ) : null}
            {wentDown ? (
              <span className="text-xs font-medium text-down">
                Went down since the previous scan
              </span>
            ) : null}
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onClose}
          aria-label="Close details"
        >
          <X aria-hidden="true" />
        </Button>
      </div>

      {host ? (
        <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-xs text-muted">Hostname</dt>
            <dd className="text-fg">{host.hostname || "—"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">MAC address</dt>
            <dd className="font-mono text-fg">
              {host.mac || "—"}
              {vendor ? <span className="block font-sans text-xs text-muted">{vendor}</span> : null}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Last answered</dt>
            <dd className="text-fg">{lastUp ? timeAgo(lastUp) : "never"}</dd>
          </div>
        </dl>
      ) : null}

      <form
        className={canEdit ? "mt-4 flex flex-wrap items-end gap-x-4 gap-y-3" : "hidden"}
        onSubmit={(event) => {
          event.preventDefault();
          if (dirty && state !== "saving") void save();
        }}
      >
        <Field label="Note" className="min-w-56 flex-1">
          <Input
            value={note}
            onChange={(event) => setNote(event.target.value)}
            maxLength={120}
            placeholder="What is this address used for?"
          />
        </Field>
        <label className="flex h-9 items-center gap-2 text-sm text-fg">
          <input
            type="checkbox"
            checked={reserved}
            onChange={(event) => setReserved(event.target.checked)}
            className="size-4"
          />
          Reserved
          <span className="text-xs text-muted">(counts as used)</span>
        </label>
        <label
          className={cn(
            "flex h-9 items-center gap-2 text-sm text-fg",
            !mayTickCritical && "cursor-not-allowed text-muted",
          )}
          title={
            mayTickCritical
              ? "Checked on its own every few minutes, with a Teams or Slack alert when it goes down. Set how in IPAM → Advanced settings → Critical devices."
              : `Critical devices need a ${planFor(FEATURES.advanced)} license.`
          }
        >
          <input
            type="checkbox"
            checked={critical}
            disabled={!mayTickCritical}
            onChange={(event) => setCritical(event.target.checked)}
            className="size-4"
          />
          Critical
          {mayTickCritical ? (
            <span className="text-xs text-muted">(alert when down)</span>
          ) : (
            <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent">
              {planFor(FEATURES.advanced)}
            </span>
          )}
        </label>
        <Button type="submit" size="sm" disabled={!dirty || state === "saving"}>
          {state === "saving" ? "Saving…" : state === "saved" ? "Saved" : "Save"}
        </Button>
        {state === "error" ? (
          <span className="text-xs text-down">Could not save. Try again.</span>
        ) : null}
      </form>
    </div>
  );
}
