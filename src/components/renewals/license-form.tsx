import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { Textarea } from "@/components/ui/textarea";
import { saveLicenseItem } from "@/lib/renewals/functions";
import {
  LICENSE_KINDS,
  type LicenseItem,
  type LicenseKind,
  type RenewalsView,
  type RenewCompany,
} from "@/lib/renewals/types";
import { CompanySelect } from "./parts";
import { errorText } from "@/lib/renewals/format";

const select =
  "pn-field h-9 w-full rounded-md border border-field bg-surface px-2.5 text-sm text-fg";

export function LicenseForm({
  editing,
  companies,
  vendors,
  onSaved,
  onCancel,
}: {
  editing: LicenseItem | null;
  companies: RenewCompany[];
  /** Vendors already used, offered as suggestions. */
  vendors: string[];
  onSaved: (view: RenewalsView) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState({
    name: editing?.name ?? "",
    kind: (editing?.kind ?? "support") as LicenseKind,
    vendor: editing?.vendor ?? "",
    appliesTo: editing?.appliesTo ?? "",
    serial: editing?.serial ?? "",
    contract: editing?.contract ?? "",
    quantity: editing?.quantity ?? "",
    starts: editing?.starts ?? "",
    expires: editing?.expires ?? "",
    notes: editing?.notes ?? "",
  });
  const [companyId, setCompanyId] = useState<string | null>(editing?.companyId ?? null);
  // No end date: perpetual licenses and the like. Saved as an empty end date.
  const [never, setNever] = useState(Boolean(editing && !editing.expires));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) =>
    setForm((prev) => ({ ...prev, [key]: event.target.value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const trimmed = Object.fromEntries(
        Object.entries(form).map(([key, value]) => [key, value.trim()]),
      ) as typeof form;
      onSaved(
        await saveLicenseItem({
          data: { ...trimmed, expires: never ? "" : trimmed.expires, id: editing?.id, companyId },
        }),
      );
    } catch (err) {
      setError(errorText(err, "Could not save the license."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title={editing ? `Edit ${editing.name}` : "Add a license or support contract"}
      actions={
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      }
    >
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-5">
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <Field label="Product or service" className="md:col-span-2">
            <Input
              value={form.name}
              onChange={set("name")}
              placeholder="FortiCare 24x7, DNA Advantage, Aruba Central…"
              required
              maxLength={160}
            />
          </Field>
          <Field label="Type">
            <select value={form.kind} onChange={set("kind")} className={select}>
              {LICENSE_KINDS.map((kind) => (
                <option key={kind.id} value={kind.id}>
                  {kind.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Vendor">
            <Input
              value={form.vendor}
              onChange={set("vendor")}
              list="pn-vendors"
              placeholder="Fortinet, Cisco, HPE Aruba…"
              maxLength={80}
            />
            <datalist id="pn-vendors">
              {vendors.map((vendor) => (
                <option key={vendor} value={vendor} />
              ))}
            </datalist>
          </Field>
          <Field label="What it covers" hint="Device, site or system." className="md:col-span-2">
            <Input
              value={form.appliesTo}
              onChange={set("appliesTo")}
              placeholder="HQ firewall pair, Branch DMM switches…"
              maxLength={300}
            />
          </Field>
          <Field
            label="Serial numbers"
            hint="One or more, separated by commas."
            className="md:col-span-2"
          >
            <Input
              value={form.serial}
              onChange={set("serial")}
              className="font-mono"
              maxLength={600}
            />
          </Field>
          <Field label="Contract or license number">
            <Input
              value={form.contract}
              onChange={set("contract")}
              className="font-mono"
              maxLength={120}
            />
          </Field>
          <Field label="Quantity" hint="Units, seats, APs…">
            <Input value={form.quantity} onChange={set("quantity")} maxLength={40} />
          </Field>
          <Field label="Starts">
            <Input type="date" value={form.starts} onChange={set("starts")} />
          </Field>
          <div className="flex flex-col">
            <Field label="Ends">
              <Input
                type="date"
                value={never ? "" : form.expires}
                onChange={set("expires")}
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
          <Field label="Supplier" className="md:col-span-2">
            <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} />
          </Field>
          <Field label="Notes" className="md:col-span-2">
            <Textarea
              value={form.notes}
              onChange={set("notes")}
              rows={2}
              className="font-sans"
              maxLength={2000}
              placeholder="Quote number, renewal steps, who approves…"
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
            {busy ? "Saving…" : editing ? "Save changes" : "Add license"}
          </Button>
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Panel>
  );
}
