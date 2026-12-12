import { CircleAlert, CircleCheck, CircleX, KeyRound, Lock } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { checkPrivateKey, type KeyCheck } from "@/lib/renewals/keycheck";
import type { PublicKeyInfo } from "@/lib/renewals/types";
import { cn } from "@/lib/utils";

/**
 * Checks that a private key belongs to a certificate. Runs in this browser only: the key is read
 * from the file or the box, compared, and then cleared. Nothing is sent to the server.
 */
export function KeyCheckBox({
  publicKey,
  onClose,
}: {
  publicKey: PublicKeyInfo;
  onClose?: () => void;
}) {
  const [pasted, setPasted] = useState("");
  const [result, setResult] = useState<KeyCheck | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  function finish(check: KeyCheck, name: string | null) {
    setResult(check);
    setFileName(name);
    // Forget the key straight away.
    setPasted("");
    if (fileInput.current) fileInput.current.value = "";
  }

  async function fromFile(file: File) {
    if (file.size > 64 * 1024)
      return finish(
        { result: "cannot", message: "That file is too big for a private key." },
        file.name,
      );
    const bytes = new Uint8Array(await file.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    finish(checkPrivateKey({ text, bytes }, publicKey), file.name);
    bytes.fill(0);
  }

  return (
    <div className="flex flex-col gap-3 rounded-md border border-border bg-raised/50 p-3">
      <div className="flex items-start justify-between gap-3">
        <p className="flex items-start gap-2 text-sm text-fg">
          <Lock className="mt-0.5 size-4 shrink-0 text-up" aria-hidden="true" />
          <span>
            <span className="font-medium">Checked here in your browser.</span>{" "}
            <span className="text-muted">
              The private key is never sent to PortBee or saved, and it's cleared as soon as the
              check is done.
            </span>
          </span>
        </p>
        {onClose ? (
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Close
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileInput}
          type="file"
          accept=".key,.pem,.der,.txt"
          className="sr-only"
          id="pn-key-file"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void fromFile(file);
          }}
        />
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => fileInput.current?.click()}
        >
          <KeyRound aria-hidden="true" />
          Pick the key file
        </Button>
        <span className="text-xs text-muted">or paste it below</span>
      </div>
      <Textarea
        value={pasted}
        onChange={(event) => setPasted(event.target.value)}
        rows={3}
        placeholder="-----BEGIN PRIVATE KEY-----"
        autoComplete="off"
        spellCheck={false}
        aria-label="Private key"
        className="text-xs"
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          size="sm"
          disabled={!pasted.trim()}
          whyDisabled="Paste the key first."
          onClick={() => finish(checkPrivateKey({ text: pasted }, publicKey), null)}
        >
          Check key
        </Button>
      </div>
      {result ? <KeyResult result={result} fileName={fileName} /> : null}
    </div>
  );
}

function KeyResult({ result, fileName }: { result: KeyCheck; fileName: string | null }) {
  const from = fileName ? ` (${fileName})` : "";
  const tone =
    result.result === "match"
      ? "border-up/40 bg-up/10 text-up"
      : result.result === "mismatch"
        ? "border-down/40 bg-down/10 text-down"
        : "border-idle/40 bg-idle/10 text-idle";
  const Icon =
    result.result === "match" ? CircleCheck : result.result === "mismatch" ? CircleX : CircleAlert;
  return (
    <p
      role="status"
      className={cn("flex items-start gap-2 rounded-md border px-3 py-2 text-sm font-medium", tone)}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>
        {result.result === "match"
          ? `The key${from} belongs to this certificate (${result.keyLabel}).`
          : result.result === "mismatch"
            ? `No match${from}. ${result.message}`
            : `${result.message}${from ? ` ${from.trim()}` : ""}`}
      </span>
    </p>
  );
}
