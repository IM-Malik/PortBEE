import {
  ChevronDown,
  ChevronRight,
  Download,
  Globe,
  KeyRound,
  Lock,
  Pencil,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { Fragment, useState } from "react";
import { Button } from "@/components/ui/button";
import { tableHead, tableWrap, td, th, tr } from "@/components/ui/table";
import { deleteCertificate, recheckCertificate } from "@/lib/renewals/functions";
import { useCan } from "@/lib/users/me";
import { downloadText } from "@/lib/renewals/sheet-file";
import type { CertItem, RenewalsView, RenewCompany } from "@/lib/renewals/types";
import { cn } from "@/lib/utils";
import { CertPreview } from "./cert-form";
import { KeyCheckBox } from "./key-check";
import { CompanyChip, ExpiryBadge } from "./parts";
import { errorText, formatDate } from "@/lib/renewals/format";
import { formatDateTime } from "@/lib/dates";

export function CertTable({
  certs,
  lockedIds,
  limitName,
  companies,
  canEdit,
  onEdit,
  onChanged,
}: {
  certs: CertItem[];
  /** Items over the license limit: read-only. */
  lockedIds: Set<string>;
  /** The edition name, for "Over the … limit". */
  limitName: string;
  companies: RenewCompany[];
  canEdit: boolean;
  onEdit: (cert: CertItem) => void;
  onChanged: (view: RenewalsView) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const company = (id: string | null) => companies.find((item) => item.id === id);
  return (
    <div className={tableWrap}>
      <table className="w-full text-left text-sm">
        <thead className={tableHead}>
          <tr>
            <th className={cn(th, "w-8 pr-0")} aria-label="Details" />
            <th className={th}>Certificate</th>
            <th className={th}>What it's for</th>
            <th className={th}>Expires</th>
            <th className={cn(th, "hidden lg:table-cell")}>Issued by</th>
            <th className={th}>Supplier</th>
          </tr>
        </thead>
        <tbody>
          {certs.map((cert) => {
            const expanded = open === cert.id;
            return (
              <Fragment key={cert.id}>
                <tr
                  className={cn(tr, "cursor-pointer", expanded && "bg-raised/60")}
                  onClick={() => setOpen(expanded ? null : cert.id)}
                >
                  <td className={cn(td, "pr-0 text-muted")}>
                    <button
                      type="button"
                      aria-expanded={expanded}
                      aria-label={`${expanded ? "Hide" : "Show"} details of ${cert.name}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        setOpen(expanded ? null : cert.id);
                      }}
                    >
                      {expanded ? (
                        <ChevronDown className="size-4" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="size-4" aria-hidden="true" />
                      )}
                    </button>
                  </td>
                  <td className={td}>
                    <div className="flex items-center gap-1.5 font-medium text-fg">
                      {lockedIds.has(cert.id) ? (
                        <Lock
                          className="size-3.5 shrink-0 text-down"
                          aria-label={`Over the ${limitName} limit`}
                        />
                      ) : null}
                      {cert.site ? (
                        <Globe
                          className="size-3.5 shrink-0 text-muted"
                          aria-label="Checked from its site"
                        />
                      ) : null}
                      <span className="break-all">{cert.name}</span>
                    </div>
                    {cert.installedOn ? (
                      <div className="text-xs text-muted">{cert.installedOn}</div>
                    ) : null}
                  </td>
                  <td className={cn(td, "text-fg")}>
                    {cert.appliesTo || <span className="text-faint">—</span>}
                  </td>
                  <td className={cn(td, "whitespace-nowrap")}>
                    <div className="flex items-center gap-2">
                      {cert.expires ? (
                        <span className="text-fg">{formatDate(cert.expires)}</span>
                      ) : null}
                      <ExpiryBadge expires={cert.expires} />
                    </div>
                  </td>
                  <td className={cn(td, "hidden text-muted lg:table-cell")}>
                    {cert.issuer || "—"}
                  </td>
                  <td className={td} onClick={(event) => event.stopPropagation()}>
                    <CompanyChip company={company(cert.companyId)} />
                  </td>
                </tr>
                {expanded ? (
                  <tr className="border-t border-border bg-raised/30">
                    <td colSpan={6} className="px-4 py-4">
                      <CertDetailsRow
                        cert={cert}
                        locked={lockedIds.has(cert.id)}
                        canEdit={canEdit}
                        onEdit={() => onEdit(cert)}
                        onChanged={onChanged}
                      />
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function CertDetailsRow({
  cert,
  locked,
  canEdit,
  onEdit,
  onChanged,
}: {
  cert: CertItem;
  locked: boolean;
  canEdit: boolean;
  onEdit: () => void;
  onChanged: (view: RenewalsView) => void;
}) {
  const [keyCheck, setKeyCheck] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState<"check" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canCheck = useCan("renewals", "use");
  async function recheck() {
    setBusy("check");
    setError(null);
    try {
      onChanged(await recheckCertificate({ data: { id: cert.id } }));
    } catch (err) {
      setError(
        errorText(
          err,
          "Could not check the certificate. Check the address is reachable, then try again.",
        ),
      );
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setBusy("remove");
    setError(null);
    try {
      onChanged(await deleteCertificate({ data: { id: cert.id } }));
    } catch (err) {
      setError(errorText(err, "Could not delete the certificate. Try again."));
      setBusy(null);
    }
  }

  const fileName = `${(cert.details?.commonName || cert.name).replace(/^\*\./, "wildcard.").replace(/[^a-z0-9.-]+/gi, "_")}.crt`;

  return (
    <div className="flex max-w-4xl flex-col gap-3">
      {cert.details ? (
        <CertPreview details={cert.details} />
      ) : (
        <p className="text-sm text-muted">
          Typed in by hand. Upload the certificate or read it from its site to see its details and
          check a private key against it.
        </p>
      )}
      {cert.site ? (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <Globe className="size-4 text-muted" aria-hidden="true" />
          <span className="font-mono text-fg">
            {cert.site.host}:{cert.site.port}
          </span>
          <span className={cn("text-muted", cert.lastCheck && !cert.lastCheck.ok && "text-down")}>
            {cert.lastCheck
              ? `${cert.lastCheck.ok ? "Checked" : "Check failed"} ${formatDateTime(cert.lastCheck.at)}${cert.lastCheck.message ? ` · ${cert.lastCheck.message}` : ""}`
              : "Not checked yet"}
          </span>
          <span className="text-xs text-faint">Checked again every day.</span>
        </p>
      ) : null}
      {cert.notes ? <p className="text-sm whitespace-pre-wrap text-fg">{cert.notes}</p> : null}
      {keyCheck && cert.details ? (
        <KeyCheckBox publicKey={cert.details.publicKey} onClose={() => setKeyCheck(false)} />
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {cert.details && cert.details.publicKey.kty !== "other" && !keyCheck ? (
          <Button type="button" variant="secondary" size="sm" onClick={() => setKeyCheck(true)}>
            <KeyRound aria-hidden="true" />
            Check a private key
          </Button>
        ) : null}
        {cert.details ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() =>
              downloadText(fileName, `${cert.details!.pem}\n`, "application/x-pem-file")
            }
          >
            <Download aria-hidden="true" />
            Download certificate
          </Button>
        ) : null}
        {canCheck && !locked && cert.site ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy !== null}
            onClick={() => void recheck()}
          >
            <RefreshCw className={cn(busy === "check" && "animate-spin")} aria-hidden="true" />
            {busy === "check" ? "Checking…" : "Check site now"}
          </Button>
        ) : null}
        {canEdit && !locked ? (
          <Button type="button" variant="secondary" size="sm" onClick={onEdit}>
            <Pencil aria-hidden="true" />
            Edit
          </Button>
        ) : null}
        {canEdit ? (
          confirm ? (
            <span className="flex items-center gap-2 text-sm">
              Delete {cert.name}?
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={busy !== null}
                onClick={() => void remove()}
              >
                {busy === "remove" ? "Deleting…" : "Delete"}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setConfirm(false)}>
                Keep
              </Button>
            </span>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setConfirm(true)}
              aria-label={`Delete ${cert.name}`}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          )
        ) : null}
      </div>
      {error ? <p className="text-sm text-down">{error}</p> : null}
    </div>
  );
}
