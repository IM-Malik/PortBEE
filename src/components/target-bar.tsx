import { ChevronDown, KeyRound, Server, ShieldAlert, X } from "lucide-react";
import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { DevicePicker } from "@/components/device-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/panel";
import type { Device, InventoryView } from "@/lib/devices/types";
import type { SwitchLogin } from "@/lib/macfind/use-login";
import { cn } from "@/lib/utils";
import { useDeviceLogins } from "@/lib/devices/use-logins";

type Open = "devices" | "login" | null;

/**
 * The one bar every tool that signs in to devices over SSH uses to say which devices and with
 * which login, and to run:
 *
 *   [ 3 of 12 switches ▾ ]  [ backup ▾ ]  ……………  [ Check ]  [ Cancel ]
 *
 * The two buttons open the same floating panel in every tool (the device tree, or the login), so
 * nothing below moves. The main button always says what happens next: with nothing chosen it
 * reads "Choose switches" and opens the list; with no login, "Add login to continue" and opens
 * the login; otherwise it runs the tool's action. A note under the bar says what else is missing.
 */
export function TargetBar({
  noun,
  view,
  loadError,
  selected,
  onSelect,
  chosen,
  total,
  foldKey,
  include,
  showVendor,
  login,
  action,
  note,
  children,
  pickerRef,
}: {
  /** What this tool works on: switch / switches, or device / devices. */
  noun: { one: string; many: string };
  view: InventoryView | null;
  loadError?: string | null;
  selected: string[];
  onSelect: (ips: string[]) => void;
  /** How many of the listed devices will really be used (ticked, not over the license limit). */
  chosen: number;
  /** How many devices this tool lists. */
  total: number;
  /** Remembers which groups are folded, per tool. */
  foldKey: string;
  include: (device: Device) => boolean;
  showVendor?: boolean;
  login: SwitchLogin;
  /** The main button. Left out when the tool has its own (MAC Lookup's is under the MAC box). */
  action?: {
    label: string;
    busyLabel: string;
    busy: boolean;
    icon?: ReactNode;
    onRun: () => void;
    onCancel?: () => void;
    /** Something else the tool needs first (nothing typed yet…): the button waits, and this says why. */
    blocked?: string | null;
  };
  /** A line under the bar, e.g. why nothing is ticked at first. */
  note?: ReactNode;
  /** Extra options under the bar (e.g. "Also copy to the server"). */
  children?: ReactNode;
  /** Lets the tool open the devices or login panel from its own button. */
  pickerRef?: MutableRefObject<((which: "devices" | "login") => void) | null>;
}) {
  const [open, setOpen] = useState<Open>(null);
  const root = useRef<HTMLDivElement>(null);

  // The floating panel closes on Esc or a click anywhere else.
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(null);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const toggle = (which: Exclude<Open, null>) =>
    setOpen((current) => (current === which ? null : which));
  // With device logins: the chosen devices that have none (they are reported, the others still run).
  const { view: logins } = useDeviceLogins();
  const withoutLogin =
    login.mode === "devices" && logins
      ? (view?.devices ?? []).filter(
          (device) =>
            selected.includes(device.ip) && include(device) && !logins.coverage[device.ip],
        )
      : [];
  if (pickerRef) pickerRef.current = (which) => setOpen(which);
  const plural = total === 1 ? noun.one : noun.many;

  // What the main button does now: the first missing thing, or the action itself.
  const step: { label: string; run: () => void; ready: boolean } =
    chosen === 0
      ? { label: `Choose ${noun.many}`, run: () => setOpen("devices"), ready: false }
      : !login.ready
        ? { label: "Add login to continue", run: () => setOpen("login"), ready: false }
        : {
            label: action?.label ?? "",
            run: () => {
              setOpen(null);
              action?.onRun();
            },
            ready: true,
          };
  const waiting = Boolean(action) && step.ready && Boolean(action?.blocked);

  return (
    <div ref={root} className="relative">
      <div className="pn-panel flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface p-2 shadow-panel">
        <Button
          type="button"
          size="sm"
          variant={open === "devices" ? "secondary" : "ghost"}
          aria-expanded={open === "devices"}
          aria-haspopup="dialog"
          onClick={() => toggle("devices")}
          title={`Choose the ${noun.many}`}
        >
          <Server aria-hidden="true" />
          <span className={cn(chosen === 0 && "text-idle")}>
            {chosen} of {total} {plural}
          </span>
          <ChevronDown
            className={cn("transition-transform", open === "devices" && "rotate-180")}
            aria-hidden="true"
          />
        </Button>
        <Button
          type="button"
          size="sm"
          variant={open === "login" ? "secondary" : "ghost"}
          aria-expanded={open === "login"}
          aria-haspopup="dialog"
          onClick={() => toggle("login")}
          title="Your login for the devices"
        >
          <KeyRound aria-hidden="true" />
          {login.mode === "devices" ? (
            <span className={cn(withoutLogin.length && "text-idle")}>
              Device logins{withoutLogin.length ? ` · ${withoutLogin.length} without` : ""}
            </span>
          ) : login.ready ? (
            <span className="max-w-[10rem] truncate">{login.username}</span>
          ) : (
            <span className="text-idle">No login</span>
          )}
          <ChevronDown
            className={cn("transition-transform", open === "login" && "rotate-180")}
            aria-hidden="true"
          />
        </Button>
        {action ? (
          <div className="flex w-full flex-wrap gap-2 sm:ml-auto sm:w-auto">
            <Button
              type="button"
              className="min-w-[10rem] flex-1 sm:flex-none"
              variant={step.ready ? "default" : "secondary"}
              onClick={step.run}
              disabled={action.busy || waiting}
            >
              {step.ready ? action.icon : null}
              {action.busy ? action.busyLabel : step.label}
            </Button>
            {action.busy && action.onCancel ? (
              <Button type="button" variant="secondary" onClick={action.onCancel}>
                <X aria-hidden="true" />
                Cancel
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {waiting || note || withoutLogin.length ? (
        <p className="mt-1.5 px-1 text-xs text-muted">
          {waiting ? <span className="text-idle">{action?.blocked}</span> : null}
          {waiting && note ? " " : null}
          {note}
          {withoutLogin.length ? (
            <span className="text-idle">
              {waiting || note ? " " : null}
              {withoutLogin.length === 1
                ? `${withoutLogin[0].name || withoutLogin[0].ip} has`
                : `${withoutLogin.length} of the chosen ${noun.many} have`}{" "}
              no login on the Devices page: {withoutLogin.length === 1 ? "it is" : "they are"}{" "}
              skipped and reported; the rest still run.
            </span>
          ) : null}
        </p>
      ) : null}
      {children}

      {open ? (
        <div
          role="dialog"
          aria-label={
            open === "devices"
              ? `${noun.many[0].toUpperCase()}${noun.many.slice(1)} to use`
              : "Login for the devices"
          }
          className="pn-panel absolute left-0 top-full z-30 mt-2 flex max-h-[min(70vh,36rem)] w-[min(34rem,calc(100vw-2rem))] flex-col rounded-lg border border-border-strong bg-surface shadow-xl"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
            <span className="text-sm font-semibold text-fg">
              {open === "devices"
                ? `${noun.many[0].toUpperCase()}${noun.many.slice(1)} · ${chosen} chosen`
                : "Login"}
            </span>
            <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(null)}>
              Done
            </Button>
          </div>
          <div className="overflow-auto p-4">
            {open === "devices" ? (
              view ? (
                <DevicePicker
                  view={view}
                  selected={selected}
                  onChange={onSelect}
                  foldKey={foldKey}
                  include={include}
                  showVendor={showVendor}
                />
              ) : (
                <p className="text-xs text-muted">{loadError ?? "Loading the device list…"}</p>
              )
            ) : (
              <LoginChoice login={login} withoutLogin={withoutLogin} />
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Device logins (the default) or one login typed for this run, the same in every tool. */
function LoginChoice({ login, withoutLogin }: { login: SwitchLogin; withoutLogin: Device[] }) {
  return (
    <div className="flex flex-col gap-3">
      <fieldset className="flex flex-col gap-2">
        <legend className="sr-only">Sign in to the devices with</legend>
        <label className="flex items-start gap-2 text-sm text-fg">
          <input
            type="radio"
            name="login-mode"
            checked={login.mode === "devices"}
            onChange={() => login.setMode("devices")}
            className="mt-1"
          />
          <span>
            <span className="font-medium">Each device's login</span>
            <span className="block text-xs leading-relaxed text-muted">
              The logins saved on the Devices page (Logins): yours first, then the shared ones.
              Nothing to type.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm text-fg">
          <input
            type="radio"
            name="login-mode"
            checked={login.mode === "typed"}
            onChange={() => login.setMode("typed")}
            className="mt-1"
          />
          <span>
            <span className="font-medium">One login for this run</span>
            <span className="block text-xs leading-relaxed text-muted">
              Typed here and used on every device. Not saved on the server.
            </span>
          </span>
        </label>
      </fieldset>
      {login.mode === "devices" ? (
        <div className="flex flex-col gap-2 border-t border-border pt-3 text-xs leading-relaxed">
          {withoutLogin.length ? (
            <p className="text-idle">
              No login for:{" "}
              {withoutLogin
                .slice(0, 8)
                .map((device) => device.name || device.ip)
                .join(", ")}
              {withoutLogin.length > 8 ? ` and ${withoutLogin.length - 8} more` : ""}. They are
              skipped and reported.
            </p>
          ) : (
            <p className="text-muted">Every chosen device has a login.</p>
          )}
          <div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => window.dispatchEvent(new Event("portbee:open-devices"))}
            >
              Manage logins on the Devices page
            </Button>
          </div>
        </div>
      ) : (
        <div className="border-t border-border pt-3">
          <LoginFields login={login} />
        </div>
      )}
    </div>
  );
}

/** The login typed for one run, the same in every tool. */
export function LoginFields({ login }: { login: SwitchLogin }) {
  const [show, setShow] = useState(false);
  const [insecure, setInsecure] = useState(false);
  useEffect(() => {
    // Over plain http on a shared network, a password can be read by anyone on the path.
    const { protocol, hostname } = window.location;
    setInsecure(
      protocol === "http:" && !["localhost", "127.0.0.1", "[::1]", "::1"].includes(hostname),
    );
  }, []);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs leading-relaxed text-muted">
        Used on every device, in every tool on this page, instead of the device logins. It stays in
        this browser and is never saved on the server.
      </p>
      <Field label="Username">
        <Input
          value={login.username}
          onChange={(event) => login.setUsername(event.target.value)}
          spellCheck={false}
          autoComplete="username"
          autoFocus={!login.username}
        />
      </Field>
      <Field label="Password">
        <Input
          type={show ? "text" : "password"}
          value={login.password}
          onChange={(event) => login.setPassword(event.target.value)}
          spellCheck={false}
          autoComplete="current-password"
          autoFocus={Boolean(login.username)}
        />
      </Field>
      <div className="flex flex-col gap-2">
        <label className="flex items-center gap-2 text-xs text-muted">
          <input
            type="checkbox"
            checked={show}
            onChange={(event) => setShow(event.target.checked)}
            className="size-3.5"
          />
          Show password
        </label>
        <label className="flex items-start gap-2 text-xs text-muted">
          <input
            type="checkbox"
            checked={login.keep}
            onChange={(event) => login.setKeep(event.target.checked)}
            className="mt-0.5 size-3.5"
          />
          <span>
            Keep my password through page refreshes. It is forgotten when this browser tab is
            closed.
          </span>
        </label>
      </div>
      {login.password ? (
        <div>
          <Button type="button" variant="secondary" size="sm" onClick={login.clearPassword}>
            Forget my password
          </Button>
        </div>
      ) : null}
      {insecure ? (
        <p className="flex items-start gap-2 rounded-md border border-idle/30 bg-idle/10 px-3 py-2 text-xs leading-relaxed text-idle">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>
            This page is not using HTTPS, so your password travels across the network unencrypted.
            Ask for HTTPS to be set up before sharing PortBee with others.
          </span>
        </p>
      ) : null}
    </div>
  );
}
