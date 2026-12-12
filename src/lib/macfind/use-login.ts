import { useSyncExternalStore } from "react";

const USERNAME_KEY = "portbee.switch-username";
const PASSWORD_KEY = "portbee.switch-password";

function read(storage: () => Storage, key: string): string {
  try {
    // Before the rename the keys started with "portcurse.": still read, so nothing is typed again.
    return (
      storage().getItem(key) ?? storage().getItem(key.replace(/^portbee\./, "portcurse.")) ?? ""
    );
  } catch {
    return "";
  }
}

function write(storage: () => Storage, key: string, value: string | null) {
  try {
    if (value === null || value === "") storage().removeItem(key);
    else storage().setItem(key, value);
  } catch {
    // Storage can be blocked by browser settings; the login then simply lasts until the page is closed.
  }
}

/**
 * Which login the tools sign in to devices with, shared by every tool on the page:
 *
 * - "devices" (the default): each device's own login, saved on the Devices page (Logins). Nothing
 *   is typed; the server picks the login per device.
 * - "typed": one login typed here, used on every device for this run. Typed once in MAC Lookup, it
 *   is there in Port Inspector, Config Backups, IPAM and Subnet Scan too.
 *
 * For a typed login:
 * - The username is remembered in this browser (it is not a secret).
 * - The password lives in memory only. If "keep" is on it also survives a page refresh,
 *   but is wiped when the browser tab is closed.
 * - Nothing here is ever sent to be saved on the server.
 */
type Mode = "devices" | "typed";
type State = { username: string; password: string; keep: boolean; mode: Mode };

const MODE_KEY = "portbee.login-mode";
const EMPTY: State = { username: "", password: "", keep: false, mode: "devices" };
let state: State = EMPTY;
let loaded = false;
const listeners = new Set<() => void>();

function set(next: Partial<State>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  // Read storage once, after the page has loaded, so server and browser render the same thing first.
  if (!loaded && typeof window !== "undefined") {
    loaded = true;
    const remembered = read(() => window.sessionStorage, PASSWORD_KEY);
    const mode: Mode = read(() => window.localStorage, MODE_KEY) === "typed" ? "typed" : "devices";
    queueMicrotask(() =>
      set({
        username: read(() => window.localStorage, USERNAME_KEY),
        password: remembered,
        keep: Boolean(remembered),
        mode,
      }),
    );
  }
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const snapshot = () => state;
const serverSnapshot = () => EMPTY;

export type SwitchLogin = ReturnType<typeof useSwitchLogin>;

export function useSwitchLogin() {
  const current = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  const typedReady = current.username.trim() !== "" && current.password !== "";
  return {
    username: current.username,
    password: current.password,
    keep: current.keep,
    mode: current.mode,
    /** Whether a tool can run: always with device logins; with a typed one once both are filled in. */
    ready: current.mode === "devices" || typedReady,
    /** What to send with a run: the typed login, or nothing (the server then uses device logins). */
    send: (current.mode === "typed" && typedReady
      ? { username: current.username.trim(), password: current.password }
      : {}) as {
      username?: string;
      password?: string;
    },
    setMode(value: Mode) {
      set({ mode: value });
      write(() => window.localStorage, MODE_KEY, value === "typed" ? "typed" : null);
    },
    setUsername(value: string) {
      set({ username: value });
      write(() => window.localStorage, USERNAME_KEY, value);
    },
    setPassword(value: string) {
      set({ password: value });
      if (state.keep) write(() => window.sessionStorage, PASSWORD_KEY, value);
    },
    setKeep(value: boolean) {
      set({ keep: value });
      write(() => window.sessionStorage, PASSWORD_KEY, value ? state.password : null);
    },
    /** Forget the password everywhere in this browser. */
    clearPassword() {
      set({ password: "", keep: false });
      write(() => window.sessionStorage, PASSWORD_KEY, null);
    },
  };
}
