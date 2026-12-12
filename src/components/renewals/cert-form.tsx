import { FileUp, Globe, PenLine, ShieldAlert, Upload } from "lucide-react";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { Textarea } from "@/components/ui/textarea";
import { readCertFile, readSiteCert, saveCertificate } from "@/lib/renewals/functions";
import { looksPrivate } from "@/lib/renewals/keycheck";
import type { CertDetails, CertItem, RenewalsView, RenewCompany } from "@/lib/renewals/types";
import { cn } from "@/lib/utils";
import { KeyCheckBox } from "./key-check";
import { CompanySelect, ExpiryBadge } from "./parts";
import { errorText, formatDate } from "@/lib/renewals/format";

type Mode = "manual" | "file" | "site";

const MODES: { id: Mode; label: string; icon: typeof PenLine; hint: string }[] = [
  { id: "manual", label: "Type it in", icon: PenLine, hint: "Name and expiry date, for anything." },
  {
    id: "file",
    label: "Upload certificate",
    icon: FileUp,
    hint: "The public certificate only (.crt, .cer, .pem).",
  },
  {
    id: "site",
    label: "Read from a site",
    icon: Globe,
    hint: "PortBee connects like a browser and reads it.",
  },
];

const PRIVATE_REFUSED =
  "This file contains a private key, so it was not sent or saved. Upload only the certificate (.crt, .cer or .pem without the key). To check your key, save the certificate first, then use “Check a private key”.";

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function CertForm({
  editing,
  companies,
  onSaved,
  onCancel,
}: {
  editing: CertItem | null;
  companies: RenewCompany[];
  onSaved: (view: RenewalsView) => void;
  onCancel: () => void;
}) {
  const startMode: Mode = editing?.site ? "site" : editing?.details ? "file" : "manual";
  const [mode, setMode] = useState<Mode>(startMode);
  const [name, setName] = useState(editing?.name ?? "");
  const [appliesTo, setAppliesTo] = useState(editing?.appliesTo ?? "");
  const [installedOn, setInstalledOn] = useState(editing?.installedOn ?? "");
  const [expires, setExpires] = useState(editing?.expires ?? "");
  // Typed in by hand, a certificate can be marked as never expiring (saved as an empty end date).
  const [never, setNever] = useState(Boolean(editing && !editing.expires));
  const [issuer, setIssuer] = useState(editing?.issuer ?? "");
  const [companyId, setCompanyId] = useState<string | null>(editing?.companyId ?? null);
  const [notes, setNotes] = useState(editing?.notes ?? "");
  // A certificate read just now (file or site). null: keep the saved one, if any.
  const [read, setRead] = useState<{ details: CertDetails; note: string | null } | null>(null);
  const [site, setSite] = useState(
    editing?.site ? `${editing.site.host}:${editing.site.port}` : "",
  );
  const [siteRead, setSiteRead] = useState<string | null>(null);
  const [daily, setDaily] = useState(editing ? editing.site !== null : true);
  const [pasted, setPasted] = useState("");
  const [busy, setBusy] = useState<"read" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [keyCheck, setKeyCheck] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  // What the form shows as "the certificate": the one read now, or the saved one when editing.
  const kept =
    read === null && editing?.details && (mode === "file" || mode === "site")
      ? editing.details
      : null;
  const shown = read?.details ?? kept;

  function adopt(details: CertDetails, note: string | null) {
    setRead({ details, note });
    setKeyCheck(false);
    if (!name.trim() || name === read?.details.commonName) setName(details.commonName);
  }

  async function readBytes(bytes: Uint8Array) {
    setError(null);
    if (looksPrivate(bytes)) {
      setRead(null);
      return setError(PRIVATE_REFUSED);
    }
    setBusy("read");
    try {
      const result = await readCertFile({ data: { base64: toBase64(bytes) } });
      adopt(
        result.details,
        result.others
          ? `The file also had ${result.others} other certificate${result.others === 1 ? "" : "s"} (the chain); this one is the server's own.`
          : null,
      );
    } catch (err) {
      setError(errorText(err, "Could not read that certificate."));
    } finally {
      setBusy(null);
    }
  }

  async function readSite() {
    setError(null);
    setBusy("read");
    try {
      const result = await readSiteCert({ data: { site } });
      setSite(result.site);
      setSiteRead(result.site);
      adopt(result.details, result.problem);
    } catch (err) {
      setError(errorText(err, "Could not read the site's certificate."));
    } finally {
      setBusy(null);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (mode === "site" && !shown) return setError("Read the site's certificate first.");
    if (mode === "site" && read && siteRead !== site)
      return setError("The address changed. Read the site again.");
    if (mode === "file" && !shown) return setError("Upload the certificate first.");
    if (mode === "manual" && !never && !expires)
      return setError("Pick the date the certificate expires, or tick Never expires.");
    setBusy("save");
    try {
      const view = await saveCertificate({
        data: {
          id: editing?.id,
          name: name.trim(),
          appliesTo: appliesTo.trim(),
          installedOn: installedOn.trim(),
          expires: mode === "manual" ? (never ? "" : expires) : (shown?.expires ?? ""),
          issuer: mode === "manual" ? issuer.trim() : (shown?.issuer ?? ""),
          companyId,
          notes: notes.trim(),
          pem: mode === "manual" ? null : (read?.details.pem ?? null),
          site: mode === "site" && daily ? site : null,
          keepDetails: mode !== "manual" && read === null,
        },
      });
      onSaved(view);
    } catch (err) {
      setError(errorText(err, "Could not save the certificate."));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Panel
      title={editing ? `Edit ${editing.name}` : "Add a certificate"}
      actions={
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      }
    >
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-5">
        <div role="radiogroup" aria-label="How to add it" className="grid gap-2 sm:grid-cols-3">
          {MODES.map((item) => {
            const Icon = item.icon;
            const active = mode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => {
                  setMode(item.id);
                  setError(null);
                }}
                className={cn(
                  "pn-choice flex items-start gap-3 rounded-md border px-3 py-2.5 text-left transition-colors",
                  active
                    ? "border-accent bg-accent-soft/60 ring-1 ring-accent"
                    : "border-border hover:bg-raised",
                )}
              >
                <Icon
                  className={cn("mt-0.5 size-4 shrink-0", active ? "text-accent" : "text-muted")}
                  aria-hidden="true"
                />
                <span className="flex flex-col">
                  <span className="text-sm font-medium text-fg">{item.label}</span>
                  <span className="text-xs text-muted">{item.hint}</span>
                </span>
              </button>
            );
          })}
        </div>

        {mode === "file" ? (
          <div className="flex flex-col gap-3">
            <div
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                const file = event.dataTransfer.files[0];
                if (file)
                  void file.arrayBuffer().then((buffer) => readBytes(new Uint8Array(buffer)));
              }}
              className="flex flex-col items-center gap-2 rounded-md border border-dashed border-border-strong px-4 py-6 text-center"
            >
              <Upload className="size-5 text-muted" aria-hidden="true" />
              <p className="text-sm text-fg">Drop the certificate file here, or</p>
              <input
                ref={fileInput}
                type="file"
                accept=".crt,.cer,.pem,.der,.cert,.txt"
                className="sr-only"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file)
                    void file.arrayBuffer().then((buffer) => readBytes(new Uint8Array(buffer)));
                  event.target.value = "";
                }}
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={busy !== null}
                onClick={() => fileInput.current?.click()}
              >
                {busy === "read" ? "Reading…" : "Pick a file"}
              </Button>
              <p className="text-xs text-muted">
                Files holding a private key (.key, .pfx, .p12) are refused before anything is sent.
              </p>
            </div>
            <details className="text-sm">
              <summary className="cursor-pointer text-muted hover:text-fg">
                Or paste the certificate text
              </summary>
              <div className="mt-2 flex flex-col gap-2">
                <Textarea
                  value={pasted}
                  onChange={(event) => setPasted(event.target.value)}
                  rows={4}
                  placeholder="-----BEGIN CERTIFICATE-----"
                  spellCheck={false}
                  className="text-xs"
                />
                <div>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={!pasted.trim() || busy !== null}
                    onClick={() =>
                      void readBytes(new TextEncoder().encode(pasted)).then(() => setPasted(""))
                    }
                  >
                    Read it
                  </Button>
                </div>
              </div>
            </details>
          </div>
        ) : null}

        {mode === "site" ? (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-end gap-2">
              <Field
                label="Site"
                hint="Host name or address, with the port if it isn't 443."
                className="min-w-64 flex-1"
              >
                <Input
                  value={site}
                  onChange={(event) => setSite(event.target.value)}
                  placeholder="vpn.example.com or 10.0.0.5:8443"
                  className="font-mono"
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      if (site.trim()) void readSite();
                    }
                  }}
                />
              </Field>
              <Button
                type="button"
                variant="secondary"
                disabled={!site.trim() || busy !== null}
                onClick={() => void readSite()}
                className="mb-[22px]"
              >
                <Globe aria-hidden="true" />
                {busy === "read" ? "Reading…" : "Read certificate"}
              </Button>
            </div>
            <label className="flex items-center gap-2 text-sm text-fg">
              <input
                type="checkbox"
                checked={daily}
                onChange={(event) => setDaily(event.target.checked)}
                className="size-4 accent-[var(--color-accent)]"
              />
              Check this site every day, so a renewed certificate updates itself
            </label>
          </div>
        ) : null}

        {shown && mode !== "manual" ? (
          <CertPreview details={shown} note={read?.note ?? null}>
            {keyCheck ? (
              <KeyCheckBox publicKey={shown.publicKey} onClose={() => setKeyCheck(false)} />
            ) : shown.publicKey.kty !== "other" ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="self-start"
                onClick={() => setKeyCheck(true)}
              >
                Check a private key against it
              </Button>
            ) : null}
          </CertPreview>
        ) : null}

        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Name">
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={shown?.commonName ?? "Wildcard company.com"}
              maxLength={160}
            />
          </Field>
          <Field label="What it's for" hint="The domain, application or service that uses it.">
            <Input
              value={appliesTo}
              onChange={(event) => setAppliesTo(event.target.value)}
              placeholder="Remote access VPN, *.company.com web, SAP portal…"
              maxLength={300}
            />
          </Field>
          <Field label="Installed on">
            <Input
              value={installedOn}
              onChange={(event) => setInstalledOn(event.target.value)}
              placeholder="FortiGate HQ, IIS web-01…"
              maxLength={300}
            />
          </Field>
          <Field label="Supplier">
            <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} />
          </Field>
          {mode === "manual" ? (
            <>
              <div className="flex flex-col">
                <Field label="Expires">
                  <Input
                    type="date"
                    value={never ? "" : expires}
                    onChange={(event) => setExpires(event.target.value)}
                    required={!never}
                    disabled={never}
                  />
                </Field>
                <label className="mt-1.5 flex items-center gap-2 text-xs text-muted">
                  <input
                    type="checkbox"
                    className="size-3.5"
                    checked={never}
                    onChange={(event) => setNever(event.target.checked)}
                  />
                  Never expires
                </label>
              </div>
              <Field label="Issued by" hint="Optional: DigiCert, Sectigo, internal CA…">
                <Input
                  value={issuer}
                  onChange={(event) => setIssuer(event.target.value)}
                  maxLength={200}
                />
              </Field>
            </>
          ) : null}
          <Field label="Notes" className="md:col-span-2">
            <Textarea
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              rows={2}
              className="font-sans"
              placeholder="CSR made on the firewall, renewal steps, who to tell…"
              maxLength={2000}
            />
          </Field>
        </div>

        {error ? (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down"
          >
            <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {error}
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button type="submit" disabled={busy !== null}>
            {busy === "save" ? "Saving…" : editing ? "Save changes" : "Add certificate"}
          </Button>
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Panel>
  );
}

/** What a certificate says, as a small card. */
export function CertPreview({
  details,
  note,
  children,
}: {
  details: CertDetails;
  note?: string | null;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-md border border-border bg-raised/40 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-sm font-semibold text-fg">{details.commonName}</span>
        <ExpiryBadge expires={details.expires} />
        {details.selfSigned ? <span className="text-xs text-muted">Self-signed</span> : null}
      </div>
      <dl className="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-[8rem_1fr]">
        <dt className="text-muted">Valid</dt>
        <dd className="text-fg">
          {formatDate(details.issued)} →{" "}
          <span className="font-medium">{formatDate(details.expires)}</span>
        </dd>
        <dt className="text-muted">Issued by</dt>
        <dd className="text-fg">{details.issuer || "—"}</dd>
        {details.names.length ? (
          <>
            <dt className="text-muted">Names</dt>
            <dd className="flex flex-wrap gap-1">
              {details.names.slice(0, 20).map((item) => (
                <span
                  key={item}
                  className="rounded bg-surface px-1.5 py-0.5 font-mono text-xs text-fg ring-1 ring-border"
                >
                  {item}
                </span>
              ))}
              {details.names.length > 20 ? (
                <span className="text-xs text-muted">+{details.names.length - 20} more</span>
              ) : null}
            </dd>
          </>
        ) : null}
        <dt className="text-muted">Key</dt>
        <dd className="text-fg">{details.keyLabel}</dd>
        <dt className="text-muted">Serial</dt>
        <dd className="font-mono text-xs break-all text-fg">{details.serial}</dd>
        <dt className="text-muted">SHA-256</dt>
        <dd className="font-mono text-xs break-all text-muted">{details.fingerprint}</dd>
      </dl>
      {note ? <p className="text-xs text-idle">{note}</p> : null}
      {children}
    </div>
  );
}
