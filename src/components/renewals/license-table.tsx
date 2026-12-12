import { ChevronDown, ChevronRight, Lock, Pencil, Trash2 } from "lucide-react";
import { Fragment, useState } from "react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { tableHead, tableWrap, td, th, tr } from "@/components/ui/table";
import { deleteLicenseItem } from "@/lib/renewals/functions";
import { kindLabel } from "@/lib/renewals/format";
import type { LicenseItem, RenewalsView, RenewCompany } from "@/lib/renewals/types";
import { cn } from "@/lib/utils";
import { CompanyChip, ExpiryBadge } from "./parts";
import { errorText, formatDate } from "@/lib/renewals/format";

export function LicenseTable({
  licenses,
  lockedIds,
  limitName,
  companies,
  canEdit,
  onEdit,
  onChanged,
}: {
  licenses: LicenseItem[];
  /** Items over the license limit: read-only. */
  lockedIds: Set<string>;
  /** The edition name, for "Over the … limit". */
  limitName: string;
  companies: RenewCompany[];
  canEdit: boolean;
  onEdit: (item: LicenseItem) => void;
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
            <th className={th}>Product</th>
            <th className={cn(th, "hidden md:table-cell")}>Type</th>
            <th className={th}>Covers</th>
            <th className={cn(th, "hidden xl:table-cell")}>Serial</th>
            <th className={th}>Ends</th>
            <th className={th}>Supplier</th>
          </tr>
        </thead>
        <tbody>
          {licenses.map((item) => {
            const expanded = open === item.id;
            return (
              <Fragment key={item.id}>
                <tr
                  className={cn(tr, "cursor-pointer", expanded && "bg-raised/60")}
                  onClick={() => setOpen(expanded ? null : item.id)}
                >
                  <td className={cn(td, "pr-0 text-muted")}>
                    <button
                      type="button"
                      aria-expanded={expanded}
                      aria-label={`${expanded ? "Hide" : "Show"} details of ${item.name}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        setOpen(expanded ? null : item.id);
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
                      {lockedIds.has(item.id) ? (
                        <Lock
                          className="size-3.5 shrink-0 text-down"
                          aria-label={`Over the ${limitName} limit`}
                        />
                      ) : null}
                      {item.name}
                    </div>
                    {item.vendor ? <div className="text-xs text-muted">{item.vendor}</div> : null}
                  </td>
                  <td className={cn(td, "hidden whitespace-nowrap text-muted md:table-cell")}>
                    {kindLabel(item.kind)}
                  </td>
                  <td className={cn(td, "text-fg")}>
                    {item.appliesTo || <span className="text-faint">—</span>}
                  </td>
                  <td
                    className={cn(
                      td,
                      "hidden max-w-48 truncate font-mono text-xs text-muted xl:table-cell",
                    )}
                    title={item.serial}
                  >
                    {item.serial || "—"}
                  </td>
                  <td className={cn(td, "whitespace-nowrap")}>
                    <div className="flex items-center gap-2">
                      {item.expires ? (
                        <span className="text-fg">{formatDate(item.expires)}</span>
                      ) : null}
                      <ExpiryBadge expires={item.expires} />
                    </div>
                  </td>
                  <td className={td} onClick={(event) => event.stopPropagation()}>
                    <CompanyChip company={company(item.companyId)} />
                  </td>
                </tr>
                {expanded ? (
                  <tr className="border-t border-border bg-raised/30">
                    <td colSpan={7} className="px-4 py-4">
                      <LicenseDetails
                        item={item}
                        locked={lockedIds.has(item.id)}
                        canEdit={canEdit}
                        onEdit={() => onEdit(item)}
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

function Row({
  label,
  value,
  mono,
  copy,
}: {
  label: string;
  value: string;
  mono?: boolean;
  copy?: boolean;
}) {
  if (!value) return null;
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd
        className={cn(
          "flex items-start gap-1 break-words whitespace-pre-wrap text-fg",
          mono && "font-mono text-xs",
        )}
      >
        <span className="min-w-0">{value}</span>
        {copy ? (
          <CopyButton
            value={value}
            label={`Copy ${label.toLowerCase()}`}
            className="-my-1 size-6"
          />
        ) : null}
      </dd>
    </>
  );
}

function LicenseDetails({
  item,
  locked,
  canEdit,
  onEdit,
  onChanged,
}: {
  item: LicenseItem;
  locked: boolean;
  canEdit: boolean;
  onEdit: () => void;
  onChanged: (view: RenewalsView) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      onChanged(await deleteLicenseItem({ data: { id: item.id } }));
    } catch (err) {
      setError(errorText(err, "Could not delete the license. Try again."));
      setBusy(false);
    }
  }

  return (
    <div className="flex max-w-4xl flex-col gap-3">
      <dl className="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-[10rem_1fr]">
        <Row label="Type" value={kindLabel(item.kind)} />
        <Row label="Vendor" value={item.vendor} />
        <Row label="Covers" value={item.appliesTo} />
        <Row label="Serial numbers" value={item.serial} mono copy />
        <Row label="Contract / license no." value={item.contract} mono copy />
        <Row label="Quantity" value={item.quantity} />
        <Row
          label="Term"
          value={
            !item.expires
              ? item.starts
                ? `${formatDate(item.starts)} → never expires`
                : "Never expires"
              : item.starts
                ? `${formatDate(item.starts)} → ${formatDate(item.expires)}`
                : `Ends ${formatDate(item.expires)}`
          }
        />
        <Row label="Notes" value={item.notes} />
      </dl>
      {canEdit ? (
        <div className="flex flex-wrap items-center gap-2">
          {!locked ? (
            <Button type="button" variant="secondary" size="sm" onClick={onEdit}>
              <Pencil aria-hidden="true" />
              Edit
            </Button>
          ) : null}
          {confirm ? (
            <span className="flex items-center gap-2 text-sm">
              Delete {item.name}?
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={busy}
                onClick={() => void remove()}
              >
                {busy ? "Deleting…" : "Delete"}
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
              aria-label={`Delete ${item.name}`}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          )}
        </div>
      ) : null}
      {error ? <p className="text-sm text-down">{error}</p> : null}
    </div>
  );
}
