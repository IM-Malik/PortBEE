import { Download, KeyRound, Lock, Upload } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { exportBackupKey, importBackupKey, setBackupEncrypt } from "@/lib/backups/functions";
import type { BackupSettings } from "@/lib/backups/types";
import { downloadText } from "@/lib/ipam/download";
import { friendlyError } from "@/lib/errors";
import { useMe } from "@/lib/users/me";
import { cn } from "@/lib/utils";

type Where = BackupSettings["encrypt"];

const CHOICES: { id: Where; label: string }[] = [
  { id: "off", label: "Off" },
  { id: "here", label: "On this server only" },
  { id: "storage", label: "On storage only" },
  { id: "both", label: "On this server and on storage" },
];

/**
 * Where config backups are encrypted (audit S-18), and the key: the owner downloads it to keep it
 * safe, or imports one on a rebuilt server.
 */
export function EncryptionPanel({
  settings,
  canEdit,
  storageMode,
  onSettings,
}: {
  settings: BackupSettings;
  canEdit: boolean;
  /** Where backups are kept: Local only, Local + Remote, or Remote. */
  storageMode: "local" | "both" | "remote" | null;
  onSettings: (next: BackupSettings) => void;
}) {
  const isOwner = useMe().role === "owner";
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [importing, setImporting] = useState(false);
  const [key, setKey] = useState("");

  async function step(work: () => Promise<void>, fallback: string) {
    setBusy(true);
    setNote(null);
    try {
      await work();
    } catch (err) {
      setNote({ ok: false, text: friendlyError(err, fallback) });
    } finally {
      setBusy(false);
    }
  }

  const choose = (encrypt: Where) =>
    step(async () => {
      const next = await setBackupEncrypt({ data: { encrypt } });
      onSettings(next);
      setNote({
        ok: true,
        text:
          encrypt === "off"
            ? "Saved: new copies are not encrypted."
            : `Saved. New copies are encrypted ${CHOICES.find((c) => c.id === encrypt)!.label.toLowerCase()}.${isOwner ? " Download the key now and keep it safe." : " Ask the owner to download the key and keep it safe."}`,
      });
    }, "Could not save where backups are encrypted. Try again.");

  const download = () =>
    step(async () => {
      const exported = await exportBackupKey();
      downloadText(`portbee-backup-key-${exported.id}.txt`, `${exported.text}\n`, "text/plain");
      onSettings({ ...settings, keyId: exported.id });
      setNote({
        ok: true,
        text: `Key ${exported.id} downloaded. Keep it somewhere safe, away from this server (a password manager, say).`,
      });
    }, "Could not download the key.");

  const importNow = () =>
    step(async () => {
      const next = await importBackupKey({ data: { key } });
      onSettings(next);
      setKey("");
      setImporting(false);
      setNote({
        ok: true,
        text: `Key ${next.keyId} imported. New copies use it; copies made with earlier keys still open.`,
      });
    }, "Could not import the key.");

  const onStorage = storageMode === "both" || storageMode === "remote";
  const storagePicked = settings.encrypt === "storage" || settings.encrypt === "both";

  return (
    <Panel title="Encryption">
      <div className="flex flex-col gap-4">
        <p className="text-xs leading-relaxed text-muted">
          Device configs hold enable secrets, VPN keys, SNMP communities and RADIUS or TACACS keys.
          Encrypted copies can only be read with the backup key; PortBee opens them as usual.
        </p>
        <Field
          label="Encrypt config backups"
          hint="Applies to copies saved or sent from now on. Copies already saved stay as they are, and every copy still opens here."
        >
          <select
            value={settings.encrypt}
            disabled={!canEdit || busy}
            onChange={(event) => void choose(event.target.value as Where)}
            className="h-9 w-full min-w-0 rounded-md border border-field bg-surface px-2 text-sm text-fg"
          >
            {CHOICES.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.label}
              </option>
            ))}
          </select>
        </Field>
        {storagePicked && !onStorage ? (
          <p className="text-xs leading-relaxed text-muted">
            Backups aren&apos;t sent to storage now. Once they are (Settings → Data storage), they
            go there encrypted.
          </p>
        ) : null}

        {settings.encrypt !== "off" || settings.keyId ? (
          <div className="flex flex-col gap-2 border-t border-border pt-4">
            <p className="flex items-center gap-2 text-[13px] font-medium text-fg">
              <KeyRound className="size-4" aria-hidden="true" />
              Backup key{settings.keyId ? ` ${settings.keyId}` : ""}
            </p>
            <p className="text-xs leading-relaxed text-muted">
              Keep a copy of the key away from this server. Without it, encrypted backups can&apos;t
              be read once this server or its data folder is lost, not even by PortBee. On a rebuilt
              server, import it here.
            </p>
            {isOwner ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void download()}
                >
                  <Download aria-hidden="true" />
                  Download key
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => setImporting((open) => !open)}
                  aria-expanded={importing}
                >
                  <Upload aria-hidden="true" />
                  Import a key
                </Button>
              </div>
            ) : (
              <p className="flex items-center gap-2 text-xs text-muted">
                <Lock className="size-3.5" aria-hidden="true" />
                Only the owner account can download or import the key.
              </p>
            )}
            {isOwner && importing ? (
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void importNow();
                }}
              >
                <Field
                  label="Backup key"
                  hint="The line from a downloaded key file, starting with portbee-backup-key-v1:"
                  className="min-w-64 flex-1"
                >
                  <Input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={key}
                    onChange={(event) => setKey(event.target.value)}
                  />
                </Field>
                <Button type="submit" size="sm" className="h-9" disabled={busy || !key.trim()}>
                  Import
                </Button>
              </form>
            ) : null}
          </div>
        ) : null}

        {note ? (
          <p className={cn("text-xs leading-relaxed", note.ok ? "text-up" : "text-down")}>
            {note.text}
          </p>
        ) : null}
      </div>
    </Panel>
  );
}
