import { HardDriveDownload, KeyRound } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Field, Panel } from "@/components/ui/panel";
import { friendlyError } from "@/lib/errors";
import { syncShareMounts } from "@/lib/storage/functions";
import { cn } from "@/lib/utils";

type Result = Awaited<ReturnType<typeof syncShareMounts>>;

/**
 * Sync with existing mounts (owner only): mounts the network shares in /etc/fstab that aren't
 * mounted now, and says whether PortBee can write to each one. Shown whenever /etc/fstab has
 * network shares, so it can be pressed again any time (after a reboot, say). Asks for the root password only when nothing else can mount them. The password is
 * kept in this form only while it is typed, sent once, and cleared straight after.
 */
export function SyncMounts({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  // Not React state: the password is read once from the field when sent, then the field is emptied.
  const field = useRef<HTMLInputElement>(null);

  async function sync(withPassword: boolean) {
    const rootPassword = withPassword ? (field.current?.value ?? "") : null;
    if (field.current) field.current.value = "";
    if (withPassword && !rootPassword) return setAskError("Type the root password.");
    setBusy(true);
    setError(null);
    setAskError(null);
    try {
      const next = await syncShareMounts({ data: { rootPassword } });
      setResult(next);
      setAsking(!withPassword && next.needsPassword && next.passwordPossible);
      if (withPassword) setAsking(false);
      onDone();
    } catch (err) {
      const text = friendlyError(err, "Could not mount the shares.");
      if (withPassword) setAskError(text);
      else setError(text);
    } finally {
      setBusy(false);
    }
  }

  const close = () => {
    if (field.current) field.current.value = "";
    setAsking(false);
    setAskError(null);
  };

  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => void sync(false)}
        >
          <HardDriveDownload aria-hidden="true" className={cn(busy && "animate-pulse")} />
          Sync with existing mounts
        </Button>
      </div>
      {error ? <p className="text-xs text-down">{error}</p> : null}
      {result && !asking ? <Outcome result={result} /> : null}

      {asking && result ? (
        <Modal label="Root password" onClose={close}>
          <Panel
            title={<span className="text-base">Mount the shares in /etc/fstab</span>}
            className="border-accent shadow-2xl"
          >
            <form
              className="flex flex-col gap-3 text-sm text-fg"
              onSubmit={(event) => {
                event.preventDefault();
                void sync(true);
              }}
            >
              <p>
                {result.left.length === 1 ? "This share isn't" : "These shares aren't"} mounted, and
                PortBee needs root to mount {result.left.length === 1 ? "it" : "them"}:
              </p>
              <ul className="flex flex-col gap-1 pl-1">
                {result.left.map((entry) => (
                  <li key={entry.mountPoint} className="font-mono text-xs">
                    {entry.source} on {entry.mountPoint}
                  </li>
                ))}
              </ul>
              <p className="text-xs leading-relaxed text-muted">
                The root password is used for this one sync (it runs mount -a for the network shares
                in /etc/fstab) and is never saved, logged or used for anything else.
              </p>
              <Field label="Root password">
                <Input
                  ref={field}
                  type="password"
                  autoComplete="off"
                  autoFocus
                  spellCheck={false}
                  name="portbee-root-once"
                />
              </Field>
              {askError ? <p className="text-xs text-down">{askError}</p> : null}
              <div className="flex justify-end gap-2 border-t border-border pt-3">
                <Button type="button" variant="ghost" size="sm" onClick={close} disabled={busy}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={busy}>
                  <KeyRound aria-hidden="true" />
                  {busy ? "Mounting…" : "Mount"}
                </Button>
              </div>
            </form>
          </Panel>
        </Modal>
      ) : null}
    </div>
  );
}

function Outcome({ result }: { result: Result }) {
  const mountedNow = result.shares
    .filter((share) => share.mounted)
    .map((share) => share.mountPoint);
  return (
    <div className="flex flex-col gap-1 text-xs leading-relaxed">
      {!result.wanted.length ? (
        <p className="text-up">
          Every network share in /etc/fstab is mounted
          {mountedNow.length ? `: ${mountedNow.join(", ")}` : ""}.
        </p>
      ) : null}
      {result.mounted.length ? (
        <p className="text-up">Mounted: {result.mounted.join(", ")}.</p>
      ) : null}
      {result.left.map((entry) => (
        <p key={entry.mountPoint} className="text-down">
          Not mounted: {entry.mountPoint}
          {entry.reason ? ` (${entry.reason})` : ""}.
        </p>
      ))}
      {result.left.length && !result.passwordPossible && result.passwordWhyNot ? (
        <p className="text-muted">{result.passwordWhyNot}</p>
      ) : null}
      {result.cantWrite.map((entry) => (
        <p key={entry.mountPoint} className="text-idle">
          {entry.fix}
        </p>
      ))}
    </div>
  );
}
