import { Plus, X } from "lucide-react";
import { useState } from "react";
import { Input } from "@/components/ui/input";
import {
  COMMON_TCP,
  COMMON_UDP,
  DEFAULT_METHODS,
  durationText,
  estimateMs,
  MAX_PORTS,
  type ScanMethods,
} from "@/lib/scan/methods";
import { cn } from "@/lib/utils";

/**
 * Choosing how a scan finds addresses in use: ping, TCP ports, UDP ports and the ARP table, in any
 * mix (ping can be left out). Each choice shows how long it would take on its own for `addresses`
 * addresses, and the total for what is chosen.
 */
export function ScanMethodsEditor({
  value,
  onChange,
  addresses,
  core,
  disabled = false,
}: {
  value: ScanMethods;
  onChange: (next: ScanMethods) => void;
  /** How many addresses the scan covers, for the time estimates. */
  addresses: number;
  /** The switches asked for ARP; empty when there are none. null: not shown (not known here). */
  core: { name: string; ip: string }[] | null;
  disabled?: boolean;
}) {
  const alone = (methods: Partial<ScanMethods>) =>
    durationText(estimateMs(addresses, { ...DEFAULT_METHODS, icmp: false, ...methods }));
  const nothing = !value.icmp && !value.tcp.length && !value.udp.length && !value.arp;
  const set = (patch: Partial<ScanMethods>) => onChange({ ...value, ...patch });

  return (
    <div className="flex flex-col gap-3 text-sm">
      <Choice
        label="Ping (ICMP)"
        checked={value.icmp}
        disabled={disabled}
        onChange={(on) => set({ icmp: on })}
        time={alone({ icmp: true })}
        hint="Up when it answers ping. Many servers, Windows PCs and printers block ping, so add another way to catch them."
      />
      <Ports
        kind="TCP"
        ports={value.tcp}
        common={COMMON_TCP}
        disabled={disabled}
        onChange={(tcp) => set({ tcp })}
        time={alone({ tcp: [1] })}
        hint="Up only when the port accepts the connection, so pick ports your devices really have open. A refused connection does not count: many firewalls refuse for every address, even empty ones."
      />
      <Ports
        kind="UDP"
        ports={value.udp}
        common={COMMON_UDP}
        disabled={disabled}
        onChange={(udp) => set({ udp })}
        time={alone({ udp: [1] })}
        hint='Up when the service replies, or the device says the port is closed. Silence proves nothing for UDP, so only add services you run. SNMP asks with the community "public".'
      />
      <Choice
        label="ARP table"
        checked={value.arp}
        disabled={disabled}
        onChange={(on) => set({ arp: on })}
        time={alone({ arp: true })}
        hint={
          <>
            Up when the address is in the ARP table of a core switch, even if it answers nothing
            else.{" "}
            <span className="font-medium text-fg">
              Only works with a core switch in the device list:
            </span>{" "}
            PortBee reads the first two switches on the Devices page that support ARP, with their
            device logins.{" "}
            {core === null ? null : core.length ? (
              <span>Now: {core.map((row) => row.name || row.ip).join(" and ")}.</span>
            ) : (
              <span className="text-idle">
                There is none in the device list yet, so ARP finds nothing.
              </span>
            )}{" "}
            Switches keep an entry for a while after a device leaves (on Cisco, up to 4 hours).
          </>
        }
      />
      <p
        className={cn(
          "rounded-md px-3 py-2 text-xs",
          nothing ? "bg-idle/10 text-idle" : "bg-raised text-muted",
        )}
      >
        {nothing ? (
          "Choose at least one way to check. With none, the scan uses ping."
        ) : (
          <>
            With these choices, a scan of {addresses.toLocaleString("en-US")}{" "}
            {addresses === 1 ? "address" : "addresses"} takes up to{" "}
            <span className="font-medium text-fg">
              {durationText(estimateMs(addresses, value))}
            </span>{" "}
            (when nothing answers; addresses that answer are quicker).
          </>
        )}
      </p>
    </div>
  );
}

function Choice({
  label,
  checked,
  disabled,
  onChange,
  time,
  hint,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
  time: string;
  hint: React.ReactNode;
}) {
  return (
    <label
      className={cn("flex items-start gap-2.5", disabled ? "cursor-default" : "cursor-pointer")}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-0.5 size-4 accent-accent"
      />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium text-fg">{label}</span>
          <span className="text-xs text-muted">{time} alone</span>
        </span>
        <span className="mt-0.5 block text-xs leading-relaxed text-muted">{hint}</span>
      </span>
    </label>
  );
}

function Ports({
  kind,
  ports,
  common,
  disabled,
  onChange,
  time,
  hint,
}: {
  kind: "TCP" | "UDP";
  ports: number[];
  common: { port: number; name: string }[];
  disabled: boolean;
  onChange: (next: number[]) => void;
  time: string;
  hint: string;
}) {
  const [typed, setTyped] = useState("");
  const full = ports.length >= MAX_PORTS;
  const toggle = (port: number) =>
    onChange(
      ports.includes(port)
        ? ports.filter((item) => item !== port)
        : full
          ? ports
          : [...ports, port].sort((a, b) => a - b),
    );
  const other = ports.filter((port) => !common.some((item) => item.port === port));
  const typedPort = Number(typed);
  const typedOk =
    Number.isInteger(typedPort) &&
    typedPort >= 1 &&
    typedPort <= 65535 &&
    !ports.includes(typedPort);
  const add = () => {
    if (!typedOk || full) return;
    onChange([...ports, typedPort].sort((a, b) => a - b));
    setTyped("");
  };
  return (
    <div className="flex items-start gap-2.5">
      <input
        type="checkbox"
        checked={ports.length > 0}
        disabled={disabled || ports.length === 0}
        onChange={() => onChange([])}
        aria-label={`${kind} ports (untick to clear)`}
        className="mt-0.5 size-4 accent-accent"
      />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium text-fg">{kind} ports</span>
          <span className="text-xs text-muted">
            {time} alone, however many ports (they are tried at the same time)
          </span>
        </p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted">{hint}</p>
        <div
          className="mt-1.5 flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label={`${kind} ports`}
        >
          {common.map((item) => {
            const on = ports.includes(item.port);
            return (
              <button
                key={item.port}
                type="button"
                aria-pressed={on}
                disabled={disabled || (!on && full)}
                onClick={() => toggle(item.port)}
                className={cn(
                  "rounded-md border px-2 py-1 text-xs transition-colors disabled:opacity-50",
                  on
                    ? "border-accent bg-accent-soft font-medium text-accent"
                    : "border-border text-muted hover:border-border-strong hover:text-fg",
                )}
              >
                {item.port} <span className={on ? "" : "text-faint"}>{item.name}</span>
              </button>
            );
          })}
          {other.map((port) => (
            <span
              key={port}
              className="inline-flex items-center gap-1 rounded-md border border-accent bg-accent-soft px-2 py-1 text-xs font-medium text-accent"
            >
              {port}
              {!disabled ? (
                <button
                  type="button"
                  onClick={() => toggle(port)}
                  aria-label={`Remove ${kind} ${port}`}
                  className="hover:text-fg"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              ) : null}
            </span>
          ))}
          {!disabled ? (
            <span className="inline-flex items-center gap-1">
              <Input
                value={typed}
                onChange={(event) => setTyped(event.target.value.replace(/\D/g, "").slice(0, 5))}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    add();
                  }
                }}
                placeholder="Other"
                inputMode="numeric"
                aria-label={`Add a ${kind} port`}
                disabled={full}
                className="h-7 w-20 text-xs"
              />
              <button
                type="button"
                onClick={add}
                disabled={!typedOk || full}
                aria-label={`Add ${kind} port`}
                className="rounded-md border border-border p-1 text-muted hover:text-fg disabled:opacity-40"
              >
                <Plus className="size-3.5" aria-hidden="true" />
              </button>
            </span>
          ) : null}
        </div>
        {full ? (
          <p className="mt-1 text-xs text-idle">
            Up to {MAX_PORTS} {kind} ports, so scans stay quick.
          </p>
        ) : null}
      </div>
    </div>
  );
}
