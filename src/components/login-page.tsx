import { BrandIcon, BrandWordmark } from "@/components/brand";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { gateLogin, gateMe, ssoStart } from "@/lib/gate/functions";
import { rememberReturn } from "@/lib/nav/return";
import {
  listenForPopupSignIn,
  POPUP_NAME,
  startPopupSignIn,
  stopPopupSignIn,
} from "@/lib/gate/popup";
import { friendlyError } from "@/lib/errors";

type Sso = { label: string } | null | undefined;

/**
 * The sign-in fields: single sign-on (when it is on), then username and password. Used by the
 * sign-in page and by the sign-in box that opens over the page when a sign-in ends.
 *
 * `popup`: single sign-on happens in a separate window, so the page behind keeps everything.
 */
function SignInForm({
  sso,
  directory = false,
  onDone,
  popup = false,
  initialUsername = "",
}: {
  sso: Sso;
  /** Directory (AD) sign-in is on: its users sign in with this same form. */
  directory?: boolean;
  onDone: (username: string) => void;
  popup?: boolean;
  initialUsername?: string;
}) {
  const [username, setUsername] = useState(initialUsername);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Waiting for the sign-in in the other window.
  const [waiting, setWaiting] = useState(false);
  const done = useRef(onDone);
  done.current = onDone;

  // While the other window is open: it tells this page when it is done (and the page asks the
  // server every few seconds too, in case the message can't get through).
  useEffect(() => {
    if (!waiting) return;
    let alive = true;
    const finish = () => {
      void gateMe()
        .then((me) => {
          if (alive && me.username) {
            stopPopupSignIn();
            done.current(me.username);
          }
        })
        .catch(() => undefined);
    };
    const stopListening = listenForPopupSignIn(finish);
    const timer = window.setInterval(finish, 3000);
    window.addEventListener("focus", finish);
    return () => {
      alive = false;
      stopListening();
      window.clearInterval(timer);
      window.removeEventListener("focus", finish);
    };
  }, [waiting]);

  async function startSso() {
    setError(null);
    // The window has to open now, in the click, or the browser blocks it; the address comes after.
    const win = popup ? window.open("about:blank", POPUP_NAME, "popup,width=520,height=700") : null;
    if (popup && !win) {
      setError(
        "Your browser blocked the sign-in window. Allow pop-ups for PortBee, then try again.",
      );
      return;
    }
    setBusy(true);
    try {
      const { url } = await ssoStart();
      if (win) {
        startPopupSignIn();
        win.location.href = url;
        win.focus();
        setWaiting(true);
        setBusy(false);
        return;
      }
      // Where they were headed (a link they opened) is where they land after signing in.
      rememberReturn(`${window.location.pathname}${window.location.search}`);
      window.location.assign(url);
    } catch (err) {
      win?.close();
      setError(friendlyError(err, "Could not start the sign-in."));
      setBusy(false);
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await gateLogin({ data: { username, password } });
      onDone(result.username);
    } catch (err) {
      setError(friendlyError(err, "Sign-in failed."));
    } finally {
      setBusy(false);
    }
  }

  if (waiting) {
    return (
      <div className="flex flex-col gap-3" aria-live="polite">
        <p className="text-sm text-fg">
          Finish signing in with {sso?.label ?? "your company account"} in the other window.
        </p>
        <p className="text-xs leading-relaxed text-muted">
          This page carries on by itself once you're signed in. Can't see the window?
        </p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" onClick={() => void startSso()}>
            Open it again
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              stopPopupSignIn();
              setWaiting(false);
            }}
          >
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
      {sso ? (
        <>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void startSso()}>
            Sign in with {sso.label}
          </Button>
          <div className="flex items-center gap-3 text-xs text-muted">
            <span className="h-px flex-1 bg-border" />
            {directory
              ? "or with your PortBee or company (AD) account"
              : "or with a PortBee account"}
            <span className="h-px flex-1 bg-border" />
          </div>
        </>
      ) : directory ? (
        <p className="text-xs text-muted">
          Sign in with your PortBee account or your company (AD) account.
        </p>
      ) : null}
      <Field label="Username">
        <Input
          value={username}
          onChange={(event) => setUsername(event.target.value)}
          autoComplete="username"
          spellCheck={false}
          autoFocus={!initialUsername}
        />
      </Field>
      <Field label="Password">
        <Input
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="current-password"
          autoFocus={Boolean(initialUsername)}
        />
      </Field>
      {error ? (
        <p className="text-sm text-down" role="alert">
          {error}
        </p>
      ) : null}
      <Button type="submit" disabled={busy || !username.trim() || !password}>
        {busy ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}

export function LoginPage({
  onDone,
  sso,
  directory,
}: {
  onDone: (username: string) => void;
  sso?: Sso;
  directory?: boolean;
}) {
  return (
    <div className="flex min-h-dvh items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-2 text-fg">
          <BrandIcon className="h-32 w-auto" />
          <BrandWordmark className="h-[38px]" />
        </div>
        <Panel title="Sign in to PortBee">
          <p className="mb-3 text-xs leading-relaxed text-muted">
            Sign in with your PortBee account. You'll enter device logins separately, in the tools
            that need them.
          </p>
          <SignInForm sso={sso} directory={directory} onDone={onDone} />
        </Panel>
      </div>
    </div>
  );
}

/**
 * Opens over the page when the sign-in ends while it is open (12 hours, a server restart, signed out
 * in another tab). Everything behind it stays as it was, and can't be clicked or typed into until
 * someone signs in. Single sign-on opens in its own window, so nothing here is lost.
 */
export function SignInAgain({
  username,
  sso,
  directory,
  onDone,
  onSignOut,
}: {
  username: string;
  sso: Sso;
  directory?: boolean;
  onDone: (username: string) => void;
  onSignOut: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    // Opening the box moves focus to its first field; the username is already there, so go to the password.
    dialog?.querySelector<HTMLInputElement>('input[type="password"]')?.focus();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby="sign-in-again-title"
      // Esc doesn't close it: the page behind can't be used until someone signs in.
      onCancel={(event) => event.preventDefault()}
      className="pn-modal m-auto max-h-[calc(100dvh-2rem)] w-[min(26rem,calc(100vw-2rem))] overflow-visible bg-transparent p-0 text-fg backdrop:bg-black/60 backdrop:backdrop-blur-[3px]"
    >
      <div className="max-h-[calc(100dvh-2rem)] overflow-auto">
        <Panel
          title={
            <span id="sign-in-again-title" className="flex items-center gap-2 text-base">
              <BrandIcon className="h-6 w-auto" />
              Your sign-in has ended
            </span>
          }
          className="shadow-2xl"
        >
          <p className="mb-3 text-sm leading-relaxed text-muted">
            Sign in again to carry on. Everything on this page stays as you left it.
          </p>
          <SignInForm
            sso={sso}
            directory={directory}
            onDone={onDone}
            popup
            initialUsername={username}
          />
          <p className="mt-4 border-t border-border pt-3 text-xs text-muted">
            Not {username}?{" "}
            <button
              type="button"
              className="font-medium text-accent underline-offset-2 hover:underline"
              onClick={onSignOut}
            >
              Go to the sign-in page
            </button>{" "}
            (what is on this page is not kept).
          </p>
        </Panel>
      </div>
    </dialog>
  );
}
