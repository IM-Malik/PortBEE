import { CircleAlert, Download, FileSpreadsheet } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { Segmented } from "@/components/ui/segmented";
import { tableHead, td, th, tr } from "@/components/ui/table";
import { importLicenseRows } from "@/lib/renewals/functions";
import {
  IMPORT_TEMPLATE,
  readLicenseRows,
  type DateOrder,
  type ImportField,
} from "@/lib/renewals/logic";
import { downloadText, readSheetFile } from "@/lib/renewals/sheet-file";
import { LICENSE_KINDS, type LicenseKind, type RenewalsView } from "@/lib/renewals/types";
import { cn } from "@/lib/utils";
import { kindLabel } from "@/lib/renewals/format";
import { errorText, formatDate } from "@/lib/renewals/format";

const FIELD_NAMES: Record<ImportField, string> = {
  name: "Product",
  kind: "Type",
  vendor: "Vendor",
  appliesTo: "Covers",
  serial: "Serial",
  contract: "Contract",
  quantity: "Quantity",
  starts: "Start",
  expires: "End",
  company: "Supplier",
  notes: "Notes",
};

export function LicenseImport({
  room,
  onDone,
  onCancel,
}: {
  room: number | null;
  onDone: (view: RenewalsView, message: string) => void;
  onCancel: () => void;
}) {
  const [rows, setRows] = useState<string[][] | null>(null);
  const [fileName, setFileName] = useState("");
  const [order, setOrder] = useState<DateOrder | null>(null);
  const [kind, setKind] = useState<LicenseKind>("support");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const parsed = useMemo(
    () => (rows ? readLicenseRows(rows, { order: order ?? undefined, kind }) : null),
    [rows, order, kind],
  );
  const good = parsed?.rows.filter((row) => !row.problem) ?? [];
  const header = rows?.[0] ?? [];

  async function pick(file: File) {
    setError(null);
    setOrder(null);
    try {
      const data = await readSheetFile(file);
      if (data.length < 2) throw new Error("The file needs a header row and at least one license.");
      setRows(data);
      setFileName(file.name);
    } catch (err) {
      setRows(null);
      setError(errorText(err, "Could not read that file."));
    }
  }

  async function run() {
    if (!parsed) return;
    setBusy(true);
    setError(null);
    try {
      const result = await importLicenseRows({ data: { rows: parsed.rows } });
      const parts = [`Imported ${result.added} license${result.added === 1 ? "" : "s"}`];
      if (result.newCompanies)
        parts.push(
          `added ${result.newCompanies} renewal compan${result.newCompanies === 1 ? "y" : "ies"} by name`,
        );
      if (result.skipped.length)
        parts.push(
          `skipped ${result.skipped.length} row${result.skipped.length === 1 ? "" : "s"} (${result.skipped
            .slice(0, 3)
            .map((item) => `row ${item.line}: ${item.reason}`)
            .join("; ")}${result.skipped.length > 3 ? "…" : ""})`,
        );
      onDone(result.view, `${parts.join(", ")}.`);
    } catch (err) {
      setError(errorText(err, "Import failed."));
    } finally {
      setBusy(false);
    }
  }

  const missing =
    parsed && (parsed.columns.name === undefined || parsed.columns.expires === undefined);

  return (
    <Panel
      title="Import licenses from Excel or CSV"
      actions={
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted">
          The first row must be the column names. PortBee recognises common ones (Product, Serial,
          Contract, End date, Reseller…). Only a product name and an end date are required. A “Renew
          with” name that isn't in your list yet is added.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInput}
            type="file"
            accept=".xlsx,.csv,.txt"
            className="sr-only"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void pick(file);
              event.target.value = "";
            }}
          />
          <Button type="button" variant="secondary" onClick={() => fileInput.current?.click()}>
            <FileSpreadsheet aria-hidden="true" />
            {rows ? "Pick another file" : "Pick a file (.xlsx or .csv)"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              downloadText("portbee-licenses-template.csv", IMPORT_TEMPLATE, "text/csv")
            }
          >
            <Download aria-hidden="true" />
            Template
          </Button>
          {fileName ? <span className="text-sm text-muted">{fileName}</span> : null}
        </div>

        {parsed ? (
          <>
            <div className="flex flex-wrap gap-x-6 gap-y-3">
              <div className="flex flex-col gap-1.5">
                <span className="text-[13px] font-medium text-fg">Columns found</span>
                <div className="flex flex-wrap gap-1">
                  {(Object.keys(FIELD_NAMES) as ImportField[]).map((field) => {
                    const index = parsed.columns[field];
                    return (
                      <span
                        key={field}
                        className={cn(
                          "rounded px-1.5 py-0.5 text-xs",
                          index === undefined
                            ? "text-faint line-through"
                            : "bg-accent-soft text-accent",
                        )}
                        title={index === undefined ? "Not in the file" : `From “${header[index]}”`}
                      >
                        {FIELD_NAMES[field]}
                      </span>
                    );
                  })}
                </div>
              </div>
              <Segmented<DateOrder>
                name="pn-date-order"
                label={
                  parsed.orderGuessed
                    ? "Dates (worked out from the file)"
                    : "Dates like 03/04/2027 mean"
                }
                value={parsed.order}
                options={[
                  { id: "dmy", label: "Day / month" },
                  { id: "mdy", label: "Month / day" },
                ]}
                onChange={setOrder}
              />
              {parsed.columns.kind === undefined ? (
                <label className="flex flex-col gap-1.5">
                  <span className="text-[13px] font-medium text-fg">Type for every row</span>
                  <select
                    value={kind}
                    onChange={(event) => setKind(event.target.value as LicenseKind)}
                    className="pn-field h-9 rounded-md border border-field bg-surface px-2.5 text-sm text-fg"
                  >
                    {LICENSE_KINDS.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>

            {missing ? (
              <p className="flex items-start gap-2 text-sm text-down">
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                Could not find a {parsed.columns.name === undefined
                  ? "product name"
                  : "end date"}{" "}
                column. Rename that column's header (for example “Product” or “End date”) and pick
                the file again.
              </p>
            ) : (
              <div className="max-h-80 overflow-auto rounded-md border border-border">
                <table className="w-full text-left text-sm">
                  <thead className={cn(tableHead, "sticky top-0 bg-surface")}>
                    <tr>
                      <th className={th}>Row</th>
                      <th className={th}>Product</th>
                      <th className={th}>Type</th>
                      <th className={th}>Covers</th>
                      <th className={th}>Ends</th>
                      <th className={th}>Supplier</th>
                      <th className={th} />
                    </tr>
                  </thead>
                  <tbody>
                    {parsed.rows.slice(0, 300).map((row) => (
                      <tr key={row.line} className={cn(tr, row.problem && "text-muted")}>
                        <td className={cn(td, "tabular-nums text-muted")}>{row.line}</td>
                        <td className={td}>{row.item.name || "—"}</td>
                        <td className={td}>{kindLabel(row.item.kind)}</td>
                        <td className={td}>{row.item.appliesTo || "—"}</td>
                        <td className={cn(td, "whitespace-nowrap")}>
                          {row.item.expires
                            ? formatDate(row.item.expires)
                            : row.problem
                              ? "—"
                              : "Never"}
                        </td>
                        <td className={td}>{row.item.company || "—"}</td>
                        <td className={cn(td, "text-down")}>
                          {row.problem ? `Skipped: ${row.problem}` : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                disabled={busy || !good.length || Boolean(missing)}
                onClick={() => void run()}
              >
                {busy
                  ? "Importing…"
                  : `Import ${good.length} license${good.length === 1 ? "" : "s"}`}
              </Button>
              {room !== null && good.length > room ? (
                <span className="text-sm text-idle">
                  Only {room} more fit in your edition; the rest will be skipped.
                </span>
              ) : null}
            </div>
          </>
        ) : null}
        {error ? (
          <p
            role="alert"
            className="rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down"
          >
            {error}
          </p>
        ) : null}
      </div>
    </Panel>
  );
}
