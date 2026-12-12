import { ChevronDown, ChevronRight, Pencil, Trash2 } from "lucide-react";
import { Fragment, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { tableHead, tableWrap, td, th, tr } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { deleteRenewCompany, saveRenewCompany } from "@/lib/renewals/functions";
import type { RenewalsView, RenewCompany } from "@/lib/renewals/types";
import { cn } from "@/lib/utils";
import { CompanyFacts } from "./parts";
import { errorText } from "@/lib/renewals/format";

const FIELDS = [
  "name",
  "contact",
  "email",
  "phone",
  "website",
  "account",
  "address",
  "notes",
] as const;
type Draft = Record<(typeof FIELDS)[number], string>;

export function CompanyForm({
  editing,
  onSaved,
  onCancel,
}: {
  editing: RenewCompany | null;
  onSaved: (view: RenewalsView, id: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(
    () => Object.fromEntries(FIELDS.map((key) => [key, editing?.[key] ?? ""])) as Draft,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (key: keyof Draft) => (event: { target: { value: string } }) =>
    setDraft((prev) => ({ ...prev, [key]: event.target.value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const data = Object.fromEntries(FIELDS.map((key) => [key, draft[key].trim()])) as Draft;
      const result = await saveRenewCompany({ data: { ...data, id: editing?.id } });
      onSaved(result.view, result.id);
    } catch (err) {
      setError(errorText(err, "Could not save the company. Try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title={editing ? `Edit ${editing.name}` : "Add a supplier you renew with"}
      actions={
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      }
    >
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-5">
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <Field label="Supplier">
            <Input
              value={draft.name}
              onChange={set("name")}
              required
              maxLength={160}
              placeholder="Reseller, distributor or vendor"
            />
          </Field>
          <Field label="Contact person">
            <Input value={draft.contact} onChange={set("contact")} maxLength={160} />
          </Field>
          <Field label="Email">
            <Input type="email" value={draft.email} onChange={set("email")} maxLength={200} />
          </Field>
          <Field label="Phone">
            <Input type="tel" value={draft.phone} onChange={set("phone")} maxLength={80} />
          </Field>
          <Field label="Website or portal">
            <Input
              value={draft.website}
              onChange={set("website")}
              maxLength={300}
              placeholder="support.example.com"
            />
          </Field>
          <Field label="Your account number">
            <Input
              value={draft.account}
              onChange={set("account")}
              maxLength={120}
              className="font-mono"
            />
          </Field>
          <Field label="Address" className="md:col-span-2 xl:col-span-1">
            <Textarea
              value={draft.address}
              onChange={set("address")}
              rows={2}
              className="font-sans"
              maxLength={600}
            />
          </Field>
          <Field label="Notes" className="md:col-span-2">
            <Textarea
              value={draft.notes}
              onChange={set("notes")}
              rows={2}
              className="font-sans"
              maxLength={2000}
              placeholder="Account manager, how to ask for a quote, payment terms…"
            />
          </Field>
        </div>
        {error ? (
          <p
            role="alert"
            className="rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down"
          >
            {error}
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button type="submit" disabled={busy}>
            {busy ? "Saving…" : editing ? "Save changes" : "Add supplier"}
          </Button>
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Panel>
  );
}

export function CompanyTable({
  companies,
  usage,
  canEdit,
  onEdit,
  onChanged,
}: {
  companies: RenewCompany[];
  /** How many certificates and licenses use each company. */
  usage: Map<string, number>;
  canEdit: boolean;
  onEdit: (company: RenewCompany) => void;
  onChanged: (view: RenewalsView) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function remove(id: string) {
    setError(null);
    try {
      onChanged(await deleteRenewCompany({ data: { id } }));
      setConfirm(null);
    } catch (err) {
      setError(errorText(err, "Could not delete the company. Try again."));
    }
  }

  return (
    <div className={tableWrap}>
      <table className="w-full text-left text-sm">
        <thead className={tableHead}>
          <tr>
            <th className={cn(th, "w-8 pr-0")} aria-label="Details" />
            <th className={th}>Supplier</th>
            <th className={th}>Contact</th>
            <th className={cn(th, "hidden md:table-cell")}>Email</th>
            <th className={cn(th, "hidden md:table-cell")}>Phone</th>
            <th className={th}>Used by</th>
          </tr>
        </thead>
        <tbody>
          {[...companies]
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((company) => {
              const expanded = open === company.id;
              const used = usage.get(company.id) ?? 0;
              return (
                <Fragment key={company.id}>
                  <tr
                    className={cn(tr, "cursor-pointer", expanded && "bg-raised/60")}
                    onClick={() => setOpen(expanded ? null : company.id)}
                  >
                    <td className={cn(td, "pr-0 text-muted")}>
                      <button
                        type="button"
                        aria-expanded={expanded}
                        aria-label={`${expanded ? "Hide" : "Show"} ${company.name}`}
                      >
                        {expanded ? (
                          <ChevronDown className="size-4" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="size-4" aria-hidden="true" />
                        )}
                      </button>
                    </td>
                    <td className={cn(td, "font-medium text-fg")}>{company.name}</td>
                    <td className={cn(td, "text-fg")}>
                      {company.contact || <span className="text-faint">—</span>}
                    </td>
                    <td className={cn(td, "hidden text-muted md:table-cell")}>
                      {company.email || "—"}
                    </td>
                    <td className={cn(td, "hidden text-muted md:table-cell")}>
                      {company.phone || "—"}
                    </td>
                    <td className={cn(td, "tabular-nums text-muted")}>
                      {used ? `${used} item${used === 1 ? "" : "s"}` : "Nothing yet"}
                    </td>
                  </tr>
                  {expanded ? (
                    <tr className="border-t border-border bg-raised/30">
                      <td colSpan={6} className="px-4 py-4">
                        <div className="flex max-w-2xl flex-col gap-3 text-sm">
                          <CompanyFacts company={company} />
                          {canEdit ? (
                            <div className="flex flex-wrap items-center gap-2">
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() => onEdit(company)}
                              >
                                <Pencil aria-hidden="true" />
                                Edit
                              </Button>
                              {confirm === company.id ? (
                                <span className="flex flex-wrap items-center gap-2">
                                  Delete {company.name}?
                                  {used
                                    ? ` ${used} item${used === 1 ? "" : "s"} will show no supplier.`
                                    : ""}
                                  <Button
                                    type="button"
                                    variant="destructive"
                                    size="sm"
                                    onClick={() => void remove(company.id)}
                                  >
                                    Delete
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => setConfirm(null)}
                                  >
                                    Keep
                                  </Button>
                                </span>
                              ) : (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => setConfirm(company.id)}
                                  aria-label={`Delete ${company.name}`}
                                >
                                  <Trash2 aria-hidden="true" />
                                </Button>
                              )}
                            </div>
                          ) : null}
                          {error && confirm === company.id ? (
                            <p className="text-down">{error}</p>
                          ) : null}
                        </div>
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
