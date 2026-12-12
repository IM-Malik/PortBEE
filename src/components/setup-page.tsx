import { BrandIcon, BrandWordmark } from "@/components/brand";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { gateSetup } from "@/lib/gate/functions";
import { friendlyError } from "@/lib/errors";

const MIN = 10;

/** Shown only on a fresh install, until the owner account exists. */
export function SetupPage({ onDone }: { onDone: (username: string) => void }) {
  const [code, setCode] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (password.length < MIN) return setError(`Use a password of at least ${MIN} characters.`);
    if (password !== repeat) return setError("The two passwords do not match.");
    setBusy(true);
    setError(null);
    try {
      const result = await gateSetup({ data: { code, username, password } });
      onDone(result.username);
    } catch (err) {
      setError(friendlyError(err, "Setup failed."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-8">
      <form onSubmit={(event) => void submit(event)} className="w-full max-w-md">
        <div className="mb-6 flex flex-col items-center gap-2 text-fg">
          <BrandIcon className="h-32 w-auto" />
          <BrandWordmark className="h-[38px]" />
        </div>
        <Panel title="Welcome to PortBee">
          <div className="flex flex-col gap-3">
            <p className="text-sm leading-relaxed text-muted">
              Create the owner account. The owner can add other users later and cannot be removed.
              This page is shown only once.
            </p>
            <Field
              label="Setup code"
              hint="Printed in the server console when PortBee started. Also in data/setup-code.txt on the server."
            >
              <Input
                value={code}
                onChange={(event) => setCode(event.target.value)}
                placeholder="XXXX-XXXX"
                spellCheck={false}
                autoComplete="off"
                className="font-mono uppercase tracking-wider"
                autoFocus
              />
            </Field>
            <Field label="Username">
              <Input
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                autoComplete="username"
                spellCheck={false}
              />
            </Field>
            <Field label="Password" hint={`At least ${MIN} characters.`}>
              <Input
                type={show ? "text" : "password"}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="new-password"
              />
            </Field>
            <Field label="Repeat password">
              <Input
                type={show ? "text" : "password"}
                value={repeat}
                onChange={(event) => setRepeat(event.target.value)}
                autoComplete="new-password"
              />
            </Field>
            <label className="flex items-center gap-2 text-xs text-muted">
              <input
                type="checkbox"
                checked={show}
                onChange={(event) => setShow(event.target.checked)}
                className="size-3.5"
              />
              Show passwords
            </label>
            {error ? <p className="text-sm text-down">{error}</p> : null}
            <Button type="submit" disabled={busy || !code.trim() || !username.trim() || !password}>
              {busy ? "Creating…" : "Create owner account"}
            </Button>
          </div>
        </Panel>
      </form>
    </div>
  );
}
