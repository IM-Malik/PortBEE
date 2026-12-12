import { useEffect, useSyncExternalStore } from "react";
import { getDeviceLogins, type DeviceLoginsView } from "./functions";

/**
 * The device logins the signed-in person can see, and which one each device uses for them.
 * Shared by the Devices page and the tools' bar, read once and again after any change. Never
 * holds a password: those stay on the server.
 */
const EVENT = "portbee:device-logins-changed";
let view: DeviceLoginsView | null = null;
let error: string | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());

function load(): Promise<void> {
  loading ??= getDeviceLogins()
    .then((next) => {
      view = next;
      error = null;
    })
    .catch((err: unknown) => {
      error = err instanceof Error ? err.message : "Could not load the device logins.";
    })
    .finally(() => {
      loading = null;
      tell();
    });
  return loading;
}

/** After a change on this page (or a device change that moves who uses what): read again everywhere. */
export function announceLoginsChanged(next?: DeviceLoginsView) {
  if (next) {
    view = next;
    tell();
  } else void load();
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENT));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!view && !loading) void load();
  return () => listeners.delete(listener);
}

export function useDeviceLogins(): {
  view: DeviceLoginsView | null;
  error: string | null;
  adopt: (next: DeviceLoginsView) => void;
} {
  const current = useSyncExternalStore(
    subscribe,
    () => view,
    () => null,
  );
  // Devices added, moved or deleted change which login they use.
  useEffect(() => {
    const again = () => void load();
    window.addEventListener("portbee:devices-changed", again);
    return () => window.removeEventListener("portbee:devices-changed", again);
  }, []);
  return { view: current, error, adopt: (next) => announceLoginsChanged(next) };
}
