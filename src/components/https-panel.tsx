import { useNavText } from "@/lib/nav/context";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileUp,
  Lock,
  LockOpen,
  RotateCw,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { Segmented } from "@/components/ui/segmented";
import { Textarea } from "@/components/ui/textarea";
import {
  cancelCertRequest,
  getHttpsStatus,
  importHttpsCert,
  importHttpsPfx,
  makeCertRequest,
  makeSelfSignedCert,
  removeHttpsCert,
} from "@/lib/tls/functions";
import type { CertInfo, HttpsStatus } from "@/lib/tls/types";
import { useCan } from "@/lib/users/me";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";
import { formatDate } from "@/lib/dates";

type Way = "selfsigned" | "ca" | "files";
type Busy = "self" | "request" | "cancel" | "import" | "remove" | null;

const message = (err: unknown) => friendlyError(err);
const lines = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean);

/** The names a new certificate should cover: the address in the browser first, then this server's own. */
function startNames(status: HttpsStatus) {
  const here =
    typeof window === "undefined" ? "" : window.location.hostname.replace(/^\[|\]$/g, "");
  const list = [here, ...status.suggested, "localhost"].filter(Boolean);
  return [...new Set(list.map((item) => item.toLowerCase()))].join("\n");
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/pkcs10" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A file picker that fills a text box (or hands over the bytes, for .pfx). */
function FilePick({
  accept,
  label,
  onText,
  onBytes,
}: {
  accept: string;
  label: string;
  onText?: (text: string, name: string) => void;
  onBytes?: (base64: string, name: string) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={ref}
        type="file"
        accept={accept}
        className="hidden"
        aria-label={label}
        onChange={async (event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          if (onBytes) {
            const bytes = new Uint8Array(await file.arrayBuffer());
            let binary = "";
            for (const byte of bytes) binary += String.fromCharCode(byte);
            onBytes(btoa(binary), file.name);
          } else onText?.(await file.text(), file.name);
        }}
      />
      <Button type="button" variant="secondary" size="sm" onClick={() => ref.current?.click()}>
        <FileUp aria-hidden="true" />
        {label}
      </Button>
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3 py-1.5 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-fg">{children}</dd>
    </div>
  );
}

function CertFacts({ cert }: { cert: CertInfo }) {
  const until = new Date(cert.until);
  return (
    <dl className="divide-y divide-border">
      <Fact label="For">
        <span className="font-mono text-[13px]">{cert.names.join(", ") || cert.subject}</span>
      </Fact>
      <Fact label="Issued by">{cert.selfSigned ? "Itself (self-signed)" : cert.issuer}</Fact>
      <Fact label="Valid until">
        <span
          className={cn(cert.days < 0 ? "text-down" : cert.days <= 30 ? "text-idle" : undefined)}
        >
          {formatDate(until)} (
          {cert.days < 0 ? `expired ${-cert.days} days ago` : `${cert.days} days left`})
        </span>
      </Fact>
      <Fact label="Chain">
        {cert.chain > 1
          ? `Server certificate + ${cert.chain - 1} from the CA`
          : cert.selfSigned
            ? "—"
            : "Server certificate only: add the CA bundle if browsers say it's incomplete"}
      </Fact>
      <Fact label="Fingerprint">
        <span className="font-mono text-xs text-muted">{cert.fingerprint}</span>
      </Fact>
    </dl>
  );
}

export function HttpsPanel() {
  const [status, setStatus] = useState<HttpsStatus | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  // How a certificate is got is in the address (?settings=https&way=files).
  const [wayParam, setWayParam] = useNavText("settings:https", "way");
  const way: Way = wayParam === "ca" || wayParam === "files" ? wayParam : "selfsigned";
  const setWay = (next: Way, replace = false) =>
    setWayParam(next === "selfsigned" ? undefined : next, replace);
  const [names, setNames] = useState("");
  const [days, setDays] = useState("825");
  // Certificate from a CA, or files from elsewhere
  const [cert, setCert] = useState("");
  const [chain, setChain] = useState("");
  const [key, setKey] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [format, setFormat] = useState<"pem" | "pfx">("pem");
  const [pfx, setPfx] = useState<{ data: string; name: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const canManage = useCan("https", "manage");

  function adopt(next: HttpsStatus) {
    setStatus(next);
    // A request waiting for its certificate opens that way, unless the address already names one.
    if (next.request && !wayParam) setWay("ca", true);
  }

  useEffect(() => {
    void getHttpsStatus()
      .then((next) => {
        adopt(next);
        setNames(next.request ? next.request.names.join("\n") : startNames(next));
      })
      .catch((err: unknown) => setNote({ ok: false, text: message(err) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the section opens
  }, []);

  async function run(
    kind: Exclude<Busy, null>,
    action: () => Promise<HttpsStatus>,
    done: (next: HttpsStatus) => string,
  ) {
    setBusy(kind);
    setNote(null);
    try {
      const next = await action();
      adopt(next);
      setNote({ ok: true, text: done(next) });
      return true;
    } catch (err) {
      setNote({ ok: false, text: message(err) });
      return false;
    } finally {
      setBusy(null);
    }
  }

  if (!status) return note ? <p className="text-sm text-down">{note.text}</p> : null;

  const installedText = (next: HttpsStatus) =>
    next.serving
      ? "Installed. It's in use within a few seconds: reload the page to see it."
      : "Installed. Restart PortBee to switch to HTTPS.";
  const clearFiles = () => {
    setCert("");
    setChain("");
    setKey("");
    setPassphrase("");
    setPfx(null);
  };

  const httpsUrl =
    typeof window === "undefined"
      ? ""
      : `https://${window.location.hostname.includes(":") ? `[${window.location.hostname}]` : window.location.hostname}:${status.serving ? (status.port ?? 8443) : 8443}`;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
      <div className="flex min-w-0 flex-col gap-5 xl:order-2">
        <Panel title="Now">
          <div className="flex flex-col gap-3">
            <p
              className={cn(
                "flex items-center gap-2 text-sm font-medium",
                status.serving ? "text-up" : "text-idle",
              )}
            >
              {status.serving ? (
                <Lock className="size-4" aria-hidden="true" />
              ) : (
                <LockOpen className="size-4" aria-hidden="true" />
              )}
              {status.serving
                ? `Serving HTTPS${status.port ? ` on port ${status.port}` : ""}`
                : "Plain HTTP: passwords cross the network unencrypted"}
            </p>
            {status.managedElsewhere ? (
              <p className="rounded-md border border-idle/30 bg-idle/10 px-3 py-2 text-xs text-idle">
                PORTBEE_TLS_CERT is set, so PortBee serves that file and not the one here. Unset it
                to manage the certificate from this page.
              </p>
            ) : null}
            {status.installed ? (
              <>
                <CertFacts cert={status.installed} />
                {status.restartNeeded ? (
                  <p className="flex gap-2 rounded-md border border-accent/30 bg-accent-soft px-3 py-2 text-xs leading-relaxed text-fg">
                    <RotateCw className="mt-0.5 size-3.5 shrink-0 text-accent" aria-hidden="true" />
                    <span>
                      Restart PortBee to switch to HTTPS. Then open{" "}
                      <span className="font-mono">{httpsUrl}</span> (plain http:// on port 8080
                      forwards there).
                    </span>
                  </p>
                ) : status.serving && !status.inUse && !status.managedElsewhere ? (
                  <p className="text-xs text-muted">
                    Putting it in place… reload the page in a few seconds. If this stays, restart
                    PortBee.
                  </p>
                ) : status.inUse ? (
                  <p className="flex items-center gap-1.5 text-xs text-up">
                    <CheckCircle2 className="size-3.5" aria-hidden="true" />
                    In use
                  </p>
                ) : null}
                <div className={cn("flex flex-wrap items-center gap-2", !canManage && "hidden")}>
                  {confirmRemove ? (
                    <>
                      <span className="text-xs text-muted">
                        Delete the certificate and its key? PortBee goes back to plain HTTP after a
                        restart.
                      </span>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        disabled={busy !== null}
                        onClick={() =>
                          void run(
                            "remove",
                            removeHttpsCert,
                            () => "Deleted. Restart PortBee to go back to plain HTTP.",
                          ).then(() => setConfirmRemove(false))
                        }
                      >
                        {busy === "remove" ? "Deleting…" : "Delete"}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setConfirmRemove(false)}
                      >
                        Keep
                      </Button>
                    </>
                  ) : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setConfirmRemove(true)}
                    >
                      <Trash2 aria-hidden="true" />
                      Delete certificate
                    </Button>
                  )}
                </div>
              </>
            ) : status.installedError ? (
              <p className="flex gap-2 rounded-md border border-down/30 bg-down/10 px-3 py-2 text-xs text-down">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                The files in data/tls can't be used: {status.installedError} Install a new
                certificate to replace them.
              </p>
            ) : status.serving ? (
              <p className="text-xs text-muted">
                No certificate here; restart PortBee to go back to plain HTTP.
              </p>
            ) : (
              <p className="text-xs leading-relaxed text-muted">
                No certificate yet. Create one on the left, then restart PortBee once. Later changes
                apply without a restart.
              </p>
            )}
          </div>
        </Panel>
        {note ? (
          <p className={cn("text-sm", note.ok ? "text-up" : "text-down")} role="status">
            {note.text}
          </p>
        ) : null}
      </div>

      {canManage ? (
        <Panel title="Get a certificate">
          <div className="flex flex-col gap-5">
            <Segmented<Way>
              name="https-way"
              label="How"
              value={way}
              onChange={(next) => {
                setWay(next);
                setNote(null);
              }}
              options={[
                { id: "selfsigned", label: "Self-signed" },
                { id: "ca", label: "Request from a certificate authority" },
                { id: "files", label: "I have the files" },
              ]}
            />

            {way === "selfsigned" ? (
              <form
                className="flex flex-col gap-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  void run(
                    "self",
                    () => makeSelfSignedCert({ data: { names: lines(names), days: Number(days) } }),
                    installedText,
                  );
                }}
              >
                <p className="text-xs leading-relaxed text-muted">
                  Made here in a second, free, and encrypts just the same. Browsers warn about it
                  until each computer trusts it (or your company deploys it by group policy), so it
                  suits a lab or a small team.
                </p>
                <NamesField value={names} onChange={setNames} />
                <Field label="Valid for (days)" hint="825 is the most Apple devices accept.">
                  <Input
                    type="number"
                    min={1}
                    max={3650}
                    value={days}
                    onChange={(event) => setDays(event.target.value)}
                    className="w-32"
                  />
                </Field>
                <div>
                  <Button type="submit" disabled={busy !== null}>
                    {busy === "self"
                      ? "Creating…"
                      : status.installed
                        ? "Create and replace the current one"
                        : "Create and install"}
                  </Button>
                </div>
              </form>
            ) : null}

            {way === "ca" ? (
              <div className="flex flex-col gap-5">
                <p className="rounded-md border border-idle/30 bg-idle/10 px-3 py-2 text-xs leading-relaxed text-idle">
                  Under development: tested with a test certificate authority, not yet with a bought
                  certificate.
                </p>
                <Step n={1} title="Create a request (CSR)" done={Boolean(status.request)}>
                  {status.request ? (
                    <div className="flex flex-col gap-3">
                      <p className="text-xs leading-relaxed text-muted">
                        For{" "}
                        <span className="font-mono text-fg">{status.request.names.join(", ")}</span>
                        . Give this text to your certificate authority (CA). The private key stays
                        on this server.
                      </p>
                      <Textarea
                        readOnly
                        value={status.request.csr}
                        rows={6}
                        spellCheck={false}
                        className="font-mono text-[11px]"
                        aria-label="Certificate request"
                      />
                      <div className="flex flex-wrap gap-2">
                        <CopyButton value={status.request.csr} label="Copy request" />
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => download("portbee.csr", status.request!.csr)}
                        >
                          <Download aria-hidden="true" />
                          Download .csr
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={busy !== null}
                          onClick={() =>
                            void run("cancel", cancelCertRequest, () => "Request cancelled.")
                          }
                        >
                          {busy === "cancel" ? "Cancelling…" : "Start over"}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <form
                      className="flex flex-col gap-4"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void run(
                          "request",
                          () => makeCertRequest({ data: { names: lines(names) } }),
                          () => "Request created. Copy it to your CA.",
                        );
                      }}
                    >
                      <p className="text-xs leading-relaxed text-muted">
                        A public CA only issues for a domain name you own (portbee.example.com), not
                        an internal IP address. A company CA (Active Directory Certificate Services)
                        can do both.
                      </p>
                      <NamesField value={names} onChange={setNames} />
                      <div>
                        <Button type="submit" disabled={busy !== null}>
                          {busy === "request" ? "Creating…" : "Create request"}
                        </Button>
                      </div>
                    </form>
                  )}
                </Step>
                <Step
                  n={2}
                  title="Install the certificate the CA sends back"
                  done={false}
                  muted={!status.request}
                >
                  <PemForm
                    cert={cert}
                    chain={chain}
                    setCert={setCert}
                    setChain={setChain}
                    disabled={!status.request || busy !== null}
                    busy={busy === "import"}
                    onSubmit={() =>
                      void run(
                        "import",
                        () => importHttpsCert({ data: { cert, chain, key: "", passphrase: "" } }),
                        installedText,
                      ).then((ok) => ok && clearFiles())
                    }
                    hint="Your certificate, and the bundle (the CA's intermediate certificates) if the CA sends one."
                  />
                </Step>
                <details className="rounded-md border border-border px-3 py-2 text-xs leading-relaxed text-muted">
                  <summary className="cursor-pointer text-sm font-medium text-fg">
                    Steps for GoDaddy
                  </summary>
                  <ol className="mt-2 list-decimal space-y-1 pl-5">
                    <li>
                      In your GoDaddy account, open the SSL certificate and choose to set it up (or
                      rekey it).
                    </li>
                    <li>Paste the request from step 1 in the CSR box and submit it.</li>
                    <li>When it is issued, download it for the server type &quot;Other&quot;.</li>
                    <li>
                      The zip has your certificate (a random name such as 2f9a….crt) and
                      gd_bundle-g2.crt, the bundle. Put them in step 2 and install.
                    </li>
                  </ol>
                </details>
              </div>
            ) : null}

            {way === "files" ? (
              <div className="flex flex-col gap-4">
                <p className="text-xs leading-relaxed text-muted">
                  You already have a certificate with its private key, for example made on another
                  server, exported from Windows or a firewall, or bought earlier.
                </p>
                <Segmented<"pem" | "pfx">
                  name="https-format"
                  label="Format"
                  value={format}
                  onChange={setFormat}
                  options={[
                    { id: "pem", label: "Certificate + key (.crt .pem .key)" },
                    { id: "pfx", label: "One file (.pfx .p12)" },
                  ]}
                />
                {format === "pem" ? (
                  <PemForm
                    cert={cert}
                    chain={chain}
                    setCert={setCert}
                    setChain={setChain}
                    disabled={busy !== null}
                    busy={busy === "import"}
                    onSubmit={() =>
                      void run(
                        "import",
                        () => importHttpsCert({ data: { cert, chain, key, passphrase } }),
                        installedText,
                      ).then((ok) => ok && clearFiles())
                    }
                  >
                    <Field
                      label="Private key"
                      hint="-----BEGIN PRIVATE KEY----- (or RSA / EC PRIVATE KEY)."
                    >
                      <div className="flex flex-col gap-2">
                        <Textarea
                          value={key}
                          onChange={(event) => setKey(event.target.value)}
                          rows={3}
                          spellCheck={false}
                          className="font-mono text-[11px]"
                          placeholder="-----BEGIN PRIVATE KEY-----"
                        />
                        <div>
                          <FilePick
                            accept=".key,.pem,.txt"
                            label="Choose key file"
                            onText={setKey}
                          />
                        </div>
                      </div>
                    </Field>
                    <Field label="Key password" hint="Only if the key is encrypted.">
                      <Input
                        type="password"
                        value={passphrase}
                        onChange={(event) => setPassphrase(event.target.value)}
                        autoComplete="new-password"
                        className="max-w-72"
                      />
                    </Field>
                  </PemForm>
                ) : (
                  <form
                    className="flex flex-col gap-4"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (!pfx) return setNote({ ok: false, text: "Choose the .pfx file first." });
                      void run(
                        "import",
                        () => importHttpsPfx({ data: { pfx: pfx.data, passphrase } }),
                        installedText,
                      ).then((ok) => ok && clearFiles());
                    }}
                  >
                    {!status.openssl ? (
                      <p className="rounded-md border border-idle/30 bg-idle/10 px-3 py-2 text-xs leading-relaxed text-idle">
                        This server has no openssl, which opening a .pfx needs
                        {status.windows
                          ? " (install Git for Windows, or OpenSSL, and restart PortBee)"
                          : ""}
                        . Or convert it on another computer and use the other format:
                        <span className="mt-1 block font-mono">
                          openssl pkcs12 -in file.pfx -nokeys -out cert.pem
                        </span>
                        <span className="block font-mono">
                          openssl pkcs12 -in file.pfx -nocerts -nodes -out key.pem
                        </span>
                      </p>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-3">
                      <FilePick
                        accept=".pfx,.p12"
                        label="Choose .pfx file"
                        onBytes={(data, name) => setPfx({ data, name })}
                      />
                      <span className="text-sm text-muted">
                        {pfx ? pfx.name : "No file chosen"}
                      </span>
                    </div>
                    <Field label="Password" hint="The one set when the file was exported.">
                      <Input
                        type="password"
                        value={passphrase}
                        onChange={(event) => setPassphrase(event.target.value)}
                        autoComplete="new-password"
                        className="max-w-72"
                      />
                    </Field>
                    <div className="flex flex-wrap items-center gap-3">
                      <Button
                        type="submit"
                        disabled={busy !== null || !status.openssl}
                        whyDisabled={
                          busy === null && "OpenSSL isn't installed on the PortBee server."
                        }
                      >
                        {busy === "import" ? "Installing…" : "Install"}
                      </Button>
                    </div>
                  </form>
                )}
              </div>
            ) : null}
          </div>
        </Panel>
      ) : (
        <p className="text-sm text-muted">Your role can see the certificate but not change it.</p>
      )}
    </div>
  );
}

function NamesField({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  return (
    <Field
      label="Names"
      hint="One per line: every address people type to reach PortBee, IP addresses included. The first is the main one."
    >
      <Textarea
        value={value}
        onChange={(event) => onChange(event.target.value)}
        rows={4}
        spellCheck={false}
        className="font-mono text-[13px]"
      />
    </Field>
  );
}

function Step({
  n,
  title,
  done,
  muted,
  children,
}: {
  n: number;
  title: string;
  done: boolean;
  muted?: boolean;
  children: ReactNode;
}) {
  return (
    <section className={cn("flex flex-col gap-3", muted && "opacity-60")}>
      <h3 className="flex items-center gap-2 text-sm font-medium text-fg">
        <span
          className={cn(
            "grid size-5 place-items-center rounded-full text-[11px]",
            done ? "bg-up/15 text-up" : "bg-accent-soft text-accent",
          )}
        >
          {done ? <CheckCircle2 className="size-3.5" aria-hidden="true" /> : n}
        </span>
        {title}
      </h3>
      {children}
    </section>
  );
}

function PemForm({
  cert,
  chain,
  setCert,
  setChain,
  disabled,
  busy,
  onSubmit,
  hint,
  children,
}: {
  cert: string;
  chain: string;
  setCert: (text: string) => void;
  setChain: (text: string) => void;
  disabled: boolean;
  busy: boolean;
  onSubmit: () => void;
  hint?: string;
  children?: ReactNode;
}) {
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {hint ? <p className="text-xs leading-relaxed text-muted">{hint}</p> : null}
      <Field
        label="Certificate"
        hint="-----BEGIN CERTIFICATE-----. A file that already holds the whole chain is fine."
      >
        <div className="flex flex-col gap-2">
          <Textarea
            value={cert}
            onChange={(event) => setCert(event.target.value)}
            rows={3}
            spellCheck={false}
            className="font-mono text-[11px]"
            placeholder="-----BEGIN CERTIFICATE-----"
            disabled={disabled && !busy}
          />
          <div>
            <FilePick
              accept=".crt,.cer,.pem,.txt"
              label="Choose certificate file"
              onText={setCert}
            />
          </div>
        </div>
      </Field>
      <Field
        label="CA bundle (intermediates)"
        hint="Optional, but browsers and phones may call the certificate incomplete without it."
      >
        <div className="flex flex-col gap-2">
          <Textarea
            value={chain}
            onChange={(event) => setChain(event.target.value)}
            rows={3}
            spellCheck={false}
            className="font-mono text-[11px]"
            placeholder="-----BEGIN CERTIFICATE-----"
            disabled={disabled && !busy}
          />
          <div>
            <FilePick
              accept=".crt,.cer,.pem,.txt,.ca-bundle"
              label="Choose bundle file"
              onText={setChain}
            />
          </div>
        </div>
      </Field>
      {children}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          disabled={disabled || !cert.trim()}
          whyDisabled={!disabled && "Paste the certificate first."}
        >
          {busy ? "Installing…" : "Install"}
        </Button>
      </div>
    </form>
  );
}
