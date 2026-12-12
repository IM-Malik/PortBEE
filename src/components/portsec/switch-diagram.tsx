import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { ChevronRight, ShieldCheck, X } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { interfaceState, modeLabel, shortName } from "@/components/portsec/port-state";
import { Addresses, ChannelMembers, VlanSummary } from "@/components/portsec/logical";
import { Status, type StatusKind } from "@/components/ui/status";
import { columnsOf, faceplates, type Block, type Socket } from "@/lib/portsec/faceplate";
import type { PortSecurityPort, PortSecuritySwitch } from "@/lib/portsec/types";
import { cn } from "@/lib/utils";

/**
 * Port security → Switch view: each switch drawn as its hardware, one faceplate per stack member,
 * top to bottom. Ports have the same colours as the table. Hover (or focus) a port for a short
 * summary; click it for everything the table shows, MAC addresses included. Ports the filters
 * leave out stay in place, faded, so the layout never jumps.
 */

// The faceplate is drawn like the hardware: dark in every look.
const CHASSIS = "border-[#3a4049] bg-[#22262c] text-[#c9d1d9]";
const SOCKET: Record<StatusKind, string> = {
  up: "bg-up-led text-[#0b1f12]",
  idle: "bg-idle-led text-[#2a1d02]",
  down: "bg-down-led text-white",
  off: "bg-[#59616b] text-[#e6e9ec]",
};

export function SwitchDiagram({
  row,
  show,
}: {
  row: PortSecuritySwitch;
  show: (port: PortSecurityPort) => boolean;
}) {
  const { plates, others } = useMemo(() => faceplates(row.ports, row.members), [row]);
  const [selected, setSelected] = useState<string | null>(null);
  const picked = row.ports.find((port) => port.interface === selected) ?? null;
  const stacked = plates.length > 1;
  // A picked port-channel lights up its member ports on the faceplate.
  const highlight = new Set(picked?.channelMembers.map((member) => member.interface) ?? []);
  const pick = (name: string) => setSelected((prev) => (prev === name ? null : name));
  const logicalGroups: [string, PortSecurityPort[]][] = (
    [
      ["Port-channels", others.filter((port) => port.kind === "port-channel")],
      ["VLAN interfaces", others.filter((port) => port.kind === "vlan")],
      ["Loopbacks and tunnels", others.filter((port) => port.kind === "logical")],
      ["Other ports", others.filter((port) => port.kind === "physical")],
    ] as [string, PortSecurityPort[]][]
  ).filter(([, list]) => list.length > 0);

  return (
    <TooltipPrimitive.Provider delayDuration={80} skipDelayDuration={0} disableHoverableContent>
      <div className="flex flex-col gap-3 px-4 py-4">
        <div className="overflow-x-auto pb-1">
          <div className="flex w-max min-w-full flex-col gap-2">
            {plates.map((plate) => (
              <div
                key={plate.member ?? "single"}
                className={cn(
                  "flex items-stretch gap-4 rounded-md border px-3 py-2.5 shadow-sm",
                  CHASSIS,
                )}
              >
                <div className="flex w-14 shrink-0 flex-col items-center justify-center gap-0.5 border-r border-[#3a4049] pr-3">
                  {plate.member !== null ? (
                    <>
                      <span className="text-lg font-semibold leading-none tabular-nums">
                        {plate.member}
                      </span>
                      <span className="text-[11px] uppercase tracking-wide text-[#8b949e]">
                        {stacked ? "Member" : "Switch"}
                      </span>
                    </>
                  ) : (
                    <span className="text-[11px] uppercase tracking-wide text-[#8b949e]">
                      Switch
                    </span>
                  )}
                </div>
                {plate.blocks.length === 0 ? (
                  <p className="self-center text-xs text-[#8b949e]">
                    No ports reported for this member.
                  </p>
                ) : (
                  plate.blocks.map((block, index) => (
                    <div
                      key={block.module}
                      className={cn(
                        "flex flex-col justify-center gap-1",
                        index > 0 && "border-l border-[#3a4049] pl-4",
                      )}
                    >
                      <BlockGrid
                        block={block}
                        show={show}
                        selected={selected}
                        highlight={highlight}
                        onPick={pick}
                      />
                      {plate.blocks.length > 1 ? (
                        <span className="text-[11px] uppercase tracking-wide text-[#8b949e]">
                          {block.module === 0
                            ? "Ports"
                            : `Uplinks${plate.blocks.length > 2 ? ` ${block.module}` : ""}`}
                        </span>
                      ) : null}
                    </div>
                  ))
                )}
              </div>
            ))}
          </div>
        </div>

        {logicalGroups.length ? (
          <div className="divide-y divide-border rounded-md border border-border">
            {logicalGroups.map(([title, list]) => (
              <LogicalGroup
                key={title}
                title={title}
                ports={list}
                show={show}
                selected={selected}
                onPick={pick}
                details={
                  picked && list.includes(picked) ? (
                    <PortDetails port={picked} onClose={() => setSelected(null)} onPick={pick} />
                  ) : null
                }
              />
            ))}
          </div>
        ) : null}

        {picked && !others.includes(picked) ? (
          <PortDetails port={picked} onClose={() => setSelected(null)} onPick={pick} />
        ) : null}
      </div>
    </TooltipPrimitive.Provider>
  );
}

const TALLY: { kind: StatusKind; label: string; dot: string }[] = [
  { kind: "up", label: "up", dot: "bg-up-led" },
  { kind: "idle", label: "down", dot: "bg-idle-led" },
  { kind: "off", label: "admin down", dot: "bg-faint/60" },
  { kind: "down", label: "faulty", dot: "bg-down-led" },
];

/**
 * One kind of logical interface under the faceplates (port-channels, VLAN interfaces…): folded at
 * first, with how many are up and down; open, a grid of same-size cards in the switch's order.
 */
function LogicalGroup({
  title,
  ports,
  show,
  selected,
  onPick,
  details,
}: {
  title: string;
  ports: PortSecurityPort[];
  show: (port: PortSecurityPort) => boolean;
  selected: string | null;
  onPick: (name: string) => void;
  details: ReactNode;
}) {
  const states = ports.map(interfaceState);
  return (
    <details className="group/logical">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 hover:bg-raised/60">
        <span className="flex items-center gap-2 text-[13px] font-medium text-fg">
          <ChevronRight
            className="size-4 text-muted transition-transform group-open/logical:rotate-90"
            aria-hidden="true"
          />
          {title}
          <span className="font-normal tabular-nums text-muted">{ports.length}</span>
        </span>
        <span className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
          {TALLY.map((tally) => {
            const count = states.filter((state) => state.kind === tally.kind).length;
            return count ? (
              <span key={tally.kind} className="inline-flex items-center gap-1.5">
                <span className={cn("size-2 rounded-full", tally.dot)} aria-hidden="true" />
                <span className="tabular-nums text-fg">{count}</span> {tally.label}
              </span>
            ) : null;
          })}
        </span>
      </summary>
      <div className="flex flex-col gap-3 border-t border-border px-3 py-3">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] gap-2">
          {ports.map((port, index) => (
            <LogicalCard
              key={port.interface}
              port={port}
              state={states[index]}
              visible={show(port)}
              selected={selected === port.interface}
              onPick={onPick}
            />
          ))}
        </div>
        {details}
      </div>
    </details>
  );
}

function LogicalCard({
  port,
  state,
  visible,
  selected,
  onPick,
}: {
  port: PortSecurityPort;
  state: ReturnType<typeof interfaceState>;
  visible: boolean;
  selected: boolean;
  onPick: (name: string) => void;
}) {
  const bundled = port.channelMembers.filter((member) => member.bundled).length;
  const detail =
    port.kind === "port-channel"
      ? [
          modeLabel(port) === "—" ? "" : modeLabel(port),
          port.channelMembers.length ? `${bundled}/${port.channelMembers.length} bundled` : "",
        ]
          .filter(Boolean)
          .join(" · ")
      : port.kind === "physical"
        ? port.vlan
          ? `VLAN ${port.vlan}`
          : ""
        : (port.addresses[0] ?? "No address");
  return (
    <button
      type="button"
      onClick={() => onPick(port.interface)}
      aria-pressed={selected}
      title={`${port.interface}: ${state.label}. ${state.help}`}
      className={cn(
        "flex min-w-0 flex-col gap-0.5 rounded-md border px-2.5 py-1.5 text-left transition-colors",
        selected
          ? "border-accent bg-accent-soft"
          : "border-border bg-surface hover:border-border-strong hover:bg-raised/50",
        !visible && !selected && "opacity-40",
      )}
    >
      <span className="flex items-center justify-between gap-2">
        <Status kind={state.kind}>
          <span className="font-mono text-[13px] text-fg">{shortName(port.interface)}</span>
        </Status>
        <span className="truncate text-[11px] text-muted">
          {state.kind === "up" ? "" : state.label}
        </span>
      </span>
      <span
        className={cn(
          "truncate text-xs",
          (port.kind === "vlan" || port.kind === "logical") && port.addresses.length
            ? "font-mono text-fg"
            : "text-muted",
        )}
      >
        {detail || "\u00a0"}
      </span>
      <span className="truncate text-xs text-muted">{port.description || "\u00a0"}</span>
    </button>
  );
}

function BlockGrid({
  block,
  show,
  selected,
  highlight,
  onPick,
}: {
  block: Block;
  show: (port: PortSecurityPort) => boolean;
  selected: string | null;
  highlight: Set<string>;
  onPick: (name: string) => void;
}) {
  const columns = columnsOf(block);
  return (
    <div className="flex">
      {columns.map(([top, bottom], index) => (
        // A wider gap after every 6 columns (12 ports), like the groups printed on a switch.
        <div
          key={top.number}
          className={cn("flex flex-col gap-1", index > 0 && (index % 6 === 0 ? "ml-3" : "ml-1"))}
        >
          <PortSocket
            socket={top}
            side="top"
            sfp={block.sfp}
            show={show}
            selected={selected}
            highlight={highlight}
            onPick={onPick}
          />
          {bottom ? (
            <PortSocket
              socket={bottom}
              side="bottom"
              sfp={block.sfp}
              show={show}
              selected={selected}
              highlight={highlight}
              onPick={onPick}
            />
          ) : null}
        </div>
      ))}
    </div>
  );
}

function PortSocket({
  socket,
  side,
  sfp,
  show,
  selected,
  highlight,
  onPick,
}: {
  socket: Socket;
  /** The row it is on: its hover card opens away from the other row, so it never covers a port. */
  side: "top" | "bottom";
  sfp: boolean;
  show: (port: PortSecurityPort) => boolean;
  selected: string | null;
  highlight: Set<string>;
  onPick: (name: string) => void;
}) {
  const size = sfp ? "h-5 w-8" : "h-6 w-7";
  const port = socket.port;
  if (!port) {
    return (
      <span
        className={cn(
          size,
          "grid place-items-center rounded-[3px] border border-dashed border-[#4a515b] text-[11px] text-[#6e7681]",
        )}
        title={`Port ${socket.number}: not reported by the switch`}
      >
        {socket.number}
      </span>
    );
  }
  const state = interfaceState(port);
  const visible = show(port);
  const isSelected = selected === port.interface;
  const inPicked = highlight.has(port.interface);
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger asChild>
        <button
          type="button"
          onClick={() => onPick(port.interface)}
          aria-label={`${port.interface}: ${state.label}${port.vlan ? `, VLAN ${port.vlan}` : ""}${port.channelGroup ? `, in ${port.channelGroup}` : ""}${port.description ? `, ${port.description}` : ""}`}
          aria-pressed={isSelected}
          data-port={port.interface}
          className={cn(
            size,
            SOCKET[state.kind],
            "relative grid place-items-center rounded-[3px] text-[11px] font-semibold tabular-nums transition-[opacity,transform,box-shadow] duration-100",
            "shadow-[inset_0_-3px_0_rgba(0,0,0,0.28)] hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white",
            isSelected && "z-10 scale-110 ring-2 ring-white ring-offset-1 ring-offset-[#22262c]",
            inPicked && "z-10 ring-2 ring-[#58a6ff] ring-offset-2 ring-offset-[#22262c]",
            !visible && !isSelected && !inPicked && "opacity-20 hover:opacity-60",
            port.violationCount > 0 && "outline outline-2 outline-offset-1 outline-down",
          )}
        >
          {socket.number}
          {port.secured ? (
            <span
              className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-white ring-1 ring-[#22262c]"
              aria-hidden="true"
            />
          ) : null}
        </button>
      </TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          sideOffset={6}
          className="pn-tip-passthrough pointer-events-none z-50 max-w-72 rounded-md border border-border-strong bg-surface px-3 py-2 text-xs text-fg shadow-lg"
        >
          <PortBrief port={port} />
          <TooltipPrimitive.Arrow className="fill-[var(--color-border-strong)]" />
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

/** The hover summary: what most people want to know at a glance. */
function PortBrief({ port }: { port: PortSecurityPort }) {
  const state = interfaceState(port);
  const learned = Math.max(port.currentMacs, port.macs.length);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-3">
        <span className="font-mono font-semibold">{port.interface}</span>
        <Status kind={state.kind}>{state.label}</Status>
      </div>
      {port.description ? <span className="text-muted">{port.description}</span> : null}
      <span className="text-muted">
        VLAN <span className="font-mono text-fg">{port.vlan || "—"}</span>
        {port.secured ? (
          <>
            {" · "}port security {learned}/{port.maxMacs}
            {port.violationCount > 0 ? (
              <span className="text-down"> · {port.violationCount} violations</span>
            ) : null}
          </>
        ) : null}
      </span>
      {port.channelGroup ? <span className="text-muted">In {port.channelGroup}</span> : null}
      {port.errDisabled ? (
        <span className="text-down">Err-disabled: {port.errReason ?? "yes"}</span>
      ) : null}
      <span className="text-[11px] text-faint">Click for details</span>
    </div>
  );
}

/** Everything the table shows for one port, under the diagram. */
function PortDetails({
  port,
  onClose,
  onPick,
}: {
  port: PortSecurityPort;
  onClose: () => void;
  onPick: (name: string) => void;
}) {
  const state = interfaceState(port);
  const learned = Math.max(port.currentMacs, port.macs.length);
  const sticky = port.stickyMacs || port.macs.filter((item) => item.type === "sticky").length;
  const description: [string, ReactNode] = [
    "Description",
    port.description || <span className="text-faint">—</span>,
  ];
  const stateRow: [string, ReactNode] = [
    "State",
    <span title={state.help}>{state.help || state.label}</span>,
  ];
  const rows: [string, ReactNode][] =
    port.kind === "vlan" || port.kind === "logical"
      ? [
          description,
          ...(port.kind === "vlan"
            ? ([["VLAN", <span className="font-mono">{port.vlan || "—"}</span>]] as [
                string,
                ReactNode,
              ][])
            : []),
          ["IP address", <Addresses port={port} />],
          ...(port.virtualIps.length
            ? ([
                [
                  "Virtual IP",
                  <span className="flex flex-col font-mono text-xs">
                    {port.virtualIps.map((ip) => (
                      <span key={ip}>{ip}</span>
                    ))}
                  </span>,
                ],
              ] as [string, ReactNode][])
            : []),
          stateRow,
          ["Line protocol", port.lineProtocol ?? "—"],
        ]
      : port.kind === "port-channel"
        ? [
            description,
            stateRow,
            ["Mode", modeLabel(port)],
            ["VLANs", <VlanSummary port={port} />],
            ["Members", <ChannelMembers members={port.channelMembers} onPick={onPick} />],
            ["Protocol", port.channelProtocol ?? "—"],
          ]
        : [
            description,
            [
              "VLAN",
              port.mode === "trunk" ? (
                <VlanSummary port={port} />
              ) : (
                <span className="font-mono">{port.vlan || "—"}</span>
              ),
            ],
            stateRow,
            ...(port.channelGroup
              ? ([
                  [
                    "Port-channel",
                    <button
                      type="button"
                      className="font-mono text-accent hover:underline"
                      onClick={() => onPick(port.channelGroup!)}
                    >
                      {port.channelGroup}
                    </button>,
                  ],
                ] as [string, ReactNode][])
              : []),
            [
              "Err-disabled",
              port.errDisabled ? (
                <span className="text-down">{port.errReason ?? "yes"}</span>
              ) : (
                "No"
              ),
            ],
            [
              "Port security",
              port.secured ? (
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="size-3.5 text-accent" aria-hidden="true" /> On
                </span>
              ) : (
                "Off"
              ),
            ],
          ];
  if (port.secured) {
    rows.push(
      ["Max MACs", port.maxMacs],
      ["Learned", sticky > 0 ? `${learned} (${sticky} sticky)` : learned],
      ["Action", port.violationMode || "—"],
      [
        "Violations",
        <span className={port.violationCount > 0 ? "font-medium text-down" : undefined}>
          {port.violationCount}
        </span>,
      ],
    );
  }
  return (
    <section
      className="rounded-md border border-border bg-raised/40"
      aria-label={`${port.interface} details`}
    >
      <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-2.5">
        <span className="flex items-center gap-3">
          <span className="font-mono text-sm font-semibold text-fg">{port.interface}</span>
          <Status kind={state.kind}>{state.label}</Status>
        </span>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-muted hover:bg-raised hover:text-fg"
          aria-label="Close details"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </header>
      <div className="grid gap-x-8 gap-y-0 px-4 py-3 md:grid-cols-2">
        {rows.map(([label, value]) => (
          <div
            key={label}
            className="grid grid-cols-[8rem_minmax(0,1fr)] gap-2 border-b border-border/60 py-1.5 text-sm last:border-b-0"
          >
            <span className="text-muted">{label}</span>
            <span className="min-w-0 break-words text-fg">{value}</span>
          </div>
        ))}
      </div>
      {port.macs.length ? (
        <div className="border-t border-border px-4 py-3">
          <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted">
            MAC addresses
          </p>
          <table className="text-left text-xs">
            <thead>
              <tr className="text-muted">
                <th className="py-1 pr-6 font-medium">MAC</th>
                <th className="py-1 pr-6 font-medium">How learned</th>
                <th className="py-1 font-medium">VLAN</th>
              </tr>
            </thead>
            <tbody>
              {port.macs.map((item) => (
                <tr key={`${item.mac}-${item.vlan}`}>
                  <td className="py-1 pr-6 font-mono text-fg">{item.mac}</td>
                  <td className="py-1 pr-6 capitalize text-muted">{item.type}</td>
                  <td className="py-1 font-mono text-muted">{item.vlan}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

/** What the colours and marks mean, shown once above the diagrams. */
export function DiagramLegend() {
  const swatch = (kind: StatusKind, label: string) => (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn("h-3 w-3.5 rounded-[2px]", SOCKET[kind])} aria-hidden="true" />
      {label}
    </span>
  );
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted">
      {swatch("up", "Up")}
      {swatch("idle", "Down / inactive")}
      {swatch("off", "Admin down / no SFP")}
      {swatch("down", "Err-disabled / faulty")}
      <span className="inline-flex items-center gap-1.5">
        <span className="relative h-3 w-3.5 rounded-[2px] bg-[#59616b]" aria-hidden="true">
          <span className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-white" />
        </span>
        Port security on
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span
          className="h-3 w-3.5 rounded-[2px] bg-[#59616b] outline outline-2 outline-offset-1 outline-down"
          aria-hidden="true"
        />
        Violations
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="h-3 w-3.5 rounded-[2px] bg-up-led opacity-20" aria-hidden="true" />
        Left out by the filters
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span
          className="h-3 w-3.5 rounded-[2px] bg-up-led ring-2 ring-[#58a6ff] ring-offset-1"
          aria-hidden="true"
        />
        In the port-channel you picked
      </span>
    </div>
  );
}
