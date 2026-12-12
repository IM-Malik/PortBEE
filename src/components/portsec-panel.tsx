import { ChevronRight, LayoutGrid, ShieldCheck, Table2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Empty } from "@/components/ui/empty";
import { Hint } from "@/components/ui/hint";
import { Panel } from "@/components/ui/panel";
import { Status } from "@/components/ui/status";
import { tableHead, tableWrap, td, th } from "@/components/ui/table";
import { TargetBar } from "@/components/target-bar";
import { lockedIpsOf } from "@/lib/devices/picker";
import { checkPortSecurity } from "@/lib/portsec/functions";
import type { PortSecurityPort, PortSecuritySwitch } from "@/lib/portsec/types";
import { isCancelled } from "@/lib/cancelled";
import { useSwitchLogin } from "@/lib/macfind/use-login";
import { useInventory } from "@/lib/devices/use-inventory";
import { formatSwitchLine } from "@/lib/switches/parse";
import { supports } from "@/lib/vendors/catalog";
import { cn } from "@/lib/utils";
import {
  matchesState,
  portState,
  shortName,
  STATE_FILTERS,
  vlanList,
  type StateFilter,
} from "@/components/portsec/port-state";
import { useNavChoice, useNavText } from "@/lib/nav/context";
import { DiagramLegend, SwitchDiagram } from "@/components/portsec/switch-diagram";
import { InterfaceTable, PortChannelTable } from "@/components/portsec/logical";
import { Badge } from "@/components/ui/badge";
import { friendlyError } from "@/lib/errors";

export function PortsecPanel() {
  // Switch IPs ticked for the next check. Nothing is ticked at first.
  const [selected, setSelected] = useState<string[]>([]);
  const [checking, setChecking] = useState(false);
  // Lets Cancel stop a check that is waiting on the switches.
  const abort = useRef<AbortController | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<PortSecuritySwitch[] | null>(null);
  // What the results show: every port, or only ports with port security; and which states.
  // These, and table or diagram, are in the address (?tool=portsec&view=diagram&scope=secured&states=err),
  // so Back, reloads and links show the same view.
  const [scope, setScopeParam] = useNavChoice<"all" | "secured">(
    "portsec",
    "scope",
    ["all", "secured"],
    "all",
  );
  const setScope = (next: "all" | "secured") => setScopeParam(next);
  const [statesParam, setStatesParam] = useNavText("portsec", "states");
  const states = (statesParam ?? "")
    .split(",")
    .filter((item): item is StateFilter => STATE_FILTERS.some((filter) => filter.id === item));
  const setStates = (next: StateFilter[]) =>
    setStatesParam(next.length ? next.join(",") : undefined, true);
  // Table, or the switches drawn as hardware. The bare address is the table; the diagram is
  // &view=diagram. The one last chosen in this browser is applied once, when the tool opens
  // without a view in its address, so Back and Forward then follow the address and nothing else.
  const [layoutParam, setLayoutParam] = useNavText("portsec", "view");
  const layout: "table" | "diagram" = layoutParam === "diagram" ? "diagram" : "table";
  useEffect(() => {
    try {
      if (!layoutParam && window.localStorage.getItem(LAYOUT_KEY) === "diagram")
        setLayoutParam("diagram", true);
    } catch {
      // Storage blocked: start with the table.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the tool opens
  }, []);
  function chooseLayout(next: "table" | "diagram") {
    setLayoutParam(next === "diagram" ? "diagram" : undefined);
    try {
      window.localStorage.setItem(LAYOUT_KEY, next);
    } catch {
      // Not remembered; fine.
    }
  }
  const login = useSwitchLogin();
  // The device inventory (edited on the Devices page). A device removed there is unticked here too.
  const inventory = useInventory((next) => {
    const ips = new Set(next.devices.map((device) => device.ip));
    setSelected((prev) => prev.filter((ip) => ips.has(ip)));
  });
  const view = inventory.view;
  const locked = view ? lockedIpsOf(view) : new Set<string>();
  const switches = (view?.devices ?? []).filter((device) =>
    supports(device.vendor, "portSecurity"),
  );
  // Switches over the license limit are never checked.
  const chosen = switches.filter(
    (device) => !locked.has(device.ip) && selected.includes(device.ip),
  );
  const selectedCount = chosen.length;

  async function check() {
    // The bar only offers the check once switches and a login are chosen; checked again here.
    if (!login.ready || selectedCount === 0) return;
    const controller = new AbortController();
    abort.current = controller;
    setChecking(true);
    setCancelled(false);
    setError(null);
    setResults(null);
    try {
      const found = await checkPortSecurity({
        data: { switches: chosen.map(formatSwitchLine), ...login.send },
        signal: controller.signal,
      });
      setResults(found.switches);
    } catch (err) {
      if (isCancelled(err, controller.signal)) setCancelled(true);
      else
        setError(
          friendlyError(
            err,
            "Could not read the switch ports. Check the switch is reachable and the login is right, then try again.",
          ),
        );
    } finally {
      abort.current = null;
      setChecking(false);
    }
  }

  const allPorts = results?.flatMap((row) => row.ports) ?? [];
  const securedCount = allPorts.filter((port) => port.secured).length;
  // The counts follow the scope, so each filter says how many ports it would show.
  const ports = scope === "secured" ? allPorts.filter((port) => port.secured) : allPorts;
  const countOf = (filter: StateFilter) =>
    ports.filter((port) => matchesState(port, filter)).length;
  const show = (port: PortSecurityPort) =>
    (scope === "all" || port.secured) &&
    (states.length === 0 || states.some((filter) => matchesState(port, filter)));
  const toggleState = (filter: StateFilter) =>
    setStates(
      states.includes(filter) ? states.filter((item) => item !== filter) : [...states, filter],
    );

  return (
    // Setup on top, results below at full width: the port table has many columns.
    <div className="flex flex-col gap-5">
      <div>
        <TargetBar
          noun={{ one: "switch", many: "switches" }}
          view={view}
          loadError={inventory.error}
          selected={selected}
          onSelect={setSelected}
          chosen={selectedCount}
          total={switches.length}
          foldKey="portSecurity"
          include={(device) => supports(device.vendor, "portSecurity")}
          login={login}
          action={{
            label: selectedCount === 1 ? "Check 1 switch" : `Check ${selectedCount} switches`,
            busyLabel: "Checking switches…",
            busy: checking,
            onRun: () => void check(),
            onCancel: () => abort.current?.abort(),
          }}
          note={
            cancelled
              ? "Check cancelled. The switch connections were closed."
              : selectedCount === 0 && switches.length > 0
                ? "None are ticked at first: each switch takes a few seconds to read."
                : null
          }
        />
      </div>

      <Panel title="Ports" bodyClassName="p-0">
        {error ? (
          <p className="m-4 rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down">
            {error}
          </p>
        ) : null}
        {!results && !error ? (
          <Empty title="No results yet">Select switches and press Check.</Empty>
        ) : null}
        {results ? (
          <div className="divide-y divide-border">
            <div className="flex flex-col gap-3 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <div
                  className="flex flex-wrap items-center gap-2"
                  role="group"
                  aria-label="Which ports"
                >
                  {(
                    [
                      ["all", `All interfaces (${allPorts.length})`],
                      ["secured", `Port security only (${securedCount})`],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={scope === id}
                      onClick={() => setScope(id)}
                      className={cn(
                        "pn-chip rounded-md border px-3 py-1.5 text-[13px] transition-colors",
                        scope === id
                          ? "border-accent bg-accent-soft font-medium text-fg"
                          : "border-border text-muted hover:border-border-strong hover:text-fg",
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div
                  className="ml-auto inline-flex rounded-md border border-border bg-raised p-0.5"
                  role="group"
                  aria-label="Show as"
                >
                  {(
                    [
                      ["table", "Table view", Table2],
                      ["diagram", "Switch view", LayoutGrid],
                    ] as const
                  ).map(([id, label, Icon]) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={layout === id}
                      onClick={() => chooseLayout(id)}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-[13px] transition-colors",
                        layout === id
                          ? "bg-surface font-medium text-fg shadow-panel ring-1 ring-border"
                          : "text-muted hover:text-fg",
                      )}
                    >
                      <Icon className="size-3.5" aria-hidden="true" />
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div
                className="flex flex-wrap items-center gap-2"
                role="group"
                aria-label="Show ports that are"
              >
                <span className="text-xs text-muted">Show:</span>
                {STATE_FILTERS.map((filter) => {
                  const on = states.includes(filter.id);
                  return (
                    <button
                      key={filter.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => toggleState(filter.id)}
                      title={filter.help}
                      className={cn(
                        "pn-chip flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors",
                        on
                          ? "border-accent bg-accent-soft font-medium text-fg"
                          : "border-border text-muted hover:border-border-strong hover:text-fg",
                      )}
                    >
                      <Status kind={filter.kind}>{filter.label}</Status>
                      <span className="tabular-nums font-semibold text-fg">
                        {countOf(filter.id)}
                      </span>
                    </button>
                  );
                })}
                {states.length ? (
                  <button
                    type="button"
                    onClick={() => setStates([])}
                    className="text-xs text-accent hover:underline"
                  >
                    Show all states
                  </button>
                ) : (
                  <span className="text-xs text-faint">Pick one or more to narrow the list.</span>
                )}
              </div>
            </div>
            {layout === "diagram" ? (
              <div className="px-4 py-2.5">
                <DiagramLegend />
              </div>
            ) : null}
            {results.map((row) => (
              <SwitchResult
                key={row.switchIp}
                row={row}
                show={show}
                filtered={scope === "secured" || states.length > 0}
                layout={layout}
              />
            ))}
          </div>
        ) : null}
      </Panel>
    </div>
  );
}

const LAYOUT_KEY = "portbee.portsec-layout";

function SwitchResult({
  row,
  show,
  filtered,
  layout,
}: {
  row: PortSecuritySwitch;
  show: (port: PortSecurityPort) => boolean;
  filtered: boolean;
  layout: "table" | "diagram";
}) {
  const ports = row.ports.filter(show);
  const physical = ports.filter((port) => port.kind === "physical");
  const channels = ports.filter((port) => port.kind === "port-channel");
  const vlans = ports.filter((port) => port.kind === "vlan");
  const otherLogical = ports.filter((port) => port.kind === "logical");
  const logicalCount = channels.length + vlans.length + otherLogical.length;
  const members =
    row.members.length > 0
      ? row.members
      : [
          ...new Set(
            physical
              .map((port) => port.member)
              .filter((member): member is number => member !== null),
          ),
        ];
  const groups =
    members.length > 1
      ? members.map((member) => ({
          member,
          ports: physical.filter((port) => port.member === member),
        }))
      : [{ member: null as number | null, ports: physical }];
  return (
    <details open className="group">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-x-3 gap-y-1 bg-raised/50 px-4 py-2.5">
        <span className="flex flex-wrap items-baseline gap-x-2.5">
          <ChevronRight
            className="size-4 text-muted transition-transform group-open:rotate-90"
            aria-hidden="true"
          />
          <span className="text-sm font-semibold text-fg">{row.switchName}</span>
          <span className="font-mono text-xs text-muted">{row.switchIp}</span>
        </span>
        <span className="text-xs text-muted">
          {row.ok
            ? [
                `${physical.length} ports`,
                logicalCount ? `${logicalCount} logical interfaces` : "",
                members.length > 1 ? `${members.length} stack members` : "",
              ]
                .filter(Boolean)
                .join(" · ")
            : row.error}
        </span>
      </summary>
      {!row.ok ? null : layout === "diagram" && row.ports.length > 0 ? (
        <SwitchDiagram row={row} show={show} />
      ) : ports.length === 0 ? (
        <div className="px-4 py-3">
          <p className="text-sm text-muted">
            {filtered
              ? "No port on this switch matches what is chosen above."
              : "No ports found in the reply."}
          </p>
          {row.raw && !filtered ? (
            <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-raised p-3 font-mono text-xs text-muted">
              {row.raw}
            </pre>
          ) : null}
        </div>
      ) : (
        <>
          {physical.length
            ? groups.map((group) =>
                group.member === null ? (
                  <PortTable key="all" ports={group.ports} />
                ) : (
                  <Section
                    key={group.member}
                    title={`Switch ${group.member}`}
                    count={`${group.ports.length} ports`}
                  >
                    {group.ports.length === 0 ? (
                      <p className="px-4 py-2 text-sm text-muted">
                        {filtered
                          ? "No port on this stack member matches."
                          : "No ports on this stack member."}
                      </p>
                    ) : (
                      <PortTable ports={group.ports} />
                    )}
                  </Section>
                ),
              )
            : null}
          {channels.length ? (
            <Section title="Port-channels" count={plural(channels.length, "port-channel")}>
              <PortChannelTable ports={channels} />
            </Section>
          ) : null}
          {vlans.length ? (
            <Section title="VLAN interfaces" count={plural(vlans.length, "interface")}>
              <InterfaceTable ports={vlans} vlans />
            </Section>
          ) : null}
          {otherLogical.length ? (
            <Section title="Loopbacks and tunnels" count={plural(otherLogical.length, "interface")}>
              <InterfaceTable ports={otherLogical} vlans={false} />
            </Section>
          ) : null}
        </>
      )}
    </details>
  );
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A folding part of one switch's results: a stack member, or a kind of logical interface. */
function Section({
  title,
  count,
  children,
}: {
  title: string;
  count: string;
  children: React.ReactNode;
}) {
  return (
    <details open className="group/member border-t border-border">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 bg-raised/30 px-4 py-2">
        <span className="flex items-center gap-2 text-xs font-semibold text-fg">
          <ChevronRight
            className="size-3.5 text-muted transition-transform group-open/member:rotate-90"
            aria-hidden="true"
          />
          {title}
        </span>
        <span className="text-xs text-muted">{count}</span>
      </summary>
      {children}
    </details>
  );
}

function PortTable({ ports }: { ports: PortSecurityPort[] }) {
  return (
    <div className={tableWrap}>
      {/* Ten columns: a little less space around each, so they fit on a laptop screen without scrolling. */}
      <table className="w-full text-left text-sm [&_td]:px-3 [&_th]:px-3">
        <thead className={tableHead}>
          <tr>
            <th className={th}>#</th>
            <th className={th}>Interface</th>
            <th className={th}>Description</th>
            <th className={th}>VLAN</th>
            <th className={th}>Status</th>
            <th className={th}>Max</th>
            <th className={th}>Learned</th>
            <th className={th}>Action</th>
            <th className={th}>Violations</th>
            <th className={th}>Err-disabled</th>
          </tr>
        </thead>
        <tbody>
          {ports.map((port, index) => (
            <PortRows key={port.interface} port={port} index={index + 1} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PortRows({ port, index }: { port: PortSecurityPort; index: number }) {
  const [open, setOpen] = useState(false);
  // Every other row is shaded in the look's "raised" colour, so rows are easy to follow across.
  // A port's MAC list, when open, shares its shade.
  const rowClass = cn(
    "border-t border-border first:border-t-0 transition-colors hover:bg-accent-soft/50",
    index % 2 === 0 ? "bg-raised" : "bg-surface",
  );
  const learned = Math.max(port.currentMacs, port.macs.length);
  const sticky = port.stickyMacs || port.macs.filter((item) => item.type === "sticky").length;
  const learnedLabel =
    sticky > 0 && sticky === learned
      ? `${learned} sticky`
      : sticky > 0
        ? `${learned} (${sticky} sticky)`
        : String(learned);
  const state = portState(port.status, port.errDisabled);

  return (
    <>
      <tr className={rowClass}>
        <td className={`${td} tabular-nums text-muted`}>{index}</td>
        <td className={`${td} whitespace-nowrap font-mono font-medium text-fg`}>
          <span className="inline-flex items-center gap-1.5">
            {port.interface}
            {port.channelGroup ? (
              <Badge title={`A member of ${port.channelGroup}`} className="font-sans">
                {shortName(port.channelGroup)}
              </Badge>
            ) : null}
            {port.secured ? (
              <Hint
                label={`${port.interface}: port security is on`}
                text={
                  <>
                    <span className="font-semibold">Port security is on.</span> This port only
                    accepts the MAC addresses it is allowed (up to Max), and acts as set under
                    Action when another device plugs in. Ports without the shield have no port
                    security.
                  </>
                }
              >
                <ShieldCheck className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
              </Hint>
            ) : null}
          </span>
        </td>
        <td className={`${td} max-w-40 truncate text-muted`} title={port.description || undefined}>
          {port.description || <span className="text-faint">—</span>}
        </td>
        <td
          className={`${td} font-mono text-xs text-muted`}
          title={
            port.mode === "trunk"
              ? `Trunk. Allowed: ${vlanList(port.allowedVlans)}${port.forwardingVlans && port.forwardingVlans !== port.allowedVlans ? `. Passing: ${vlanList(port.forwardingVlans)}` : ""}. Native: ${port.nativeVlan ?? "1"}.`
              : undefined
          }
        >
          {port.vlan || "—"}
        </td>
        <td className={`${td} whitespace-nowrap`}>
          <span title={state.help}>
            <Status kind={state.kind}>{state.label}</Status>
          </span>
        </td>
        {!port.secured ? (
          // No port security: an empty mark in each of its columns, so the columns stay lined up.
          <>
            {[0, 1, 2, 3].map((cell) => (
              <td key={cell} className={`${td} text-faint`} title="No port security on this port">
                —
              </td>
            ))}
          </>
        ) : (
          <>
            <td className={`${td} tabular-nums text-muted`}>{port.maxMacs}</td>
            <td className={td}>
              {port.macs.length > 0 ? (
                <button
                  type="button"
                  className="whitespace-nowrap tabular-nums font-medium text-accent hover:underline"
                  onClick={() => setOpen((value) => !value)}
                >
                  {learnedLabel}
                </button>
              ) : (
                <span className="tabular-nums text-fg">{learnedLabel}</span>
              )}
            </td>
            <td className={`${td} text-muted`}>{port.violationMode}</td>
            <td
              className={`${td} tabular-nums ${port.violationCount > 0 ? "font-medium text-down" : "text-muted"}`}
            >
              {port.violationCount}
            </td>
          </>
        )}
        <td className={td}>
          {port.errDisabled ? (
            <span className="whitespace-nowrap text-down">{port.errReason ?? "yes"}</span>
          ) : (
            <span className="text-muted">No</span>
          )}
        </td>
      </tr>
      {open && port.macs.length > 0 ? (
        <tr className={rowClass}>
          <td className={td} />
          <td className={td} colSpan={9}>
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-muted">
                  <th className="py-1 pr-4 font-medium">MAC</th>
                  <th className="py-1 pr-4 font-medium">How learned</th>
                  <th className="py-1 font-medium">VLAN</th>
                </tr>
              </thead>
              <tbody>
                {port.macs.map((item) => (
                  <tr key={`${item.mac}-${item.vlan}`}>
                    <td className="py-1 pr-4 font-mono text-fg">{item.mac}</td>
                    <td className="py-1 pr-4 capitalize text-muted">{item.type}</td>
                    <td className="py-1 font-mono text-muted">{item.vlan}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </td>
        </tr>
      ) : null}
    </>
  );
}
