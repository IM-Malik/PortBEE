import { Download, Upload } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { Status } from "@/components/ui/status";
import { tableHead, tableWrap, td, th, tr } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { parseNetworkList } from "@/lib/ipam/csv";
import { useLicense } from "@/lib/license/use-license";
import { downloadText } from "@/lib/ipam/download";
import type { IpamNet } from "@/lib/ipam/types";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";

type ImportResult = { added: number; skipped: { cidr: string; reason: string }[] };

const EXAMPLE =
  "network,name,vlan\r\n10.10.0.0/24,Servers,10\r\n10.10.1.0/24,Printers,20\r\n10.10.2.0/23,Wi-Fi guests,30\r\n";

/** Paste a list or load a CSV, check it, and add every good row in one go. */
export function ImportPanel({
  nets,
  onImport,
  onClose,
}: {
  nets: IpamNet[];
  onImport: (rows: { cidr: string; name: string; vlan: string }[]) => Promise<ImportResult>;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const existing = useMemo(() => new Set(nets.map((net) => net.cidr)), [nets]);
  // Only this many more subnets fit with the current license. Rows after that are marked and skipped.
  const subnetLimit = useLicense().limits.subnets;
  const room = subnetLimit === null ? Infinity : Math.max(0, subnetLimit - nets.length);
  const rows = useMemo(() => {
    let fits = 0;
    return parseNetworkList(text).map((row) => {
      const duplicate = !row.error && existing.has(row.cidr);
      let problem = row.error ?? (duplicate ? "Already in IPAM" : null);
      if (!problem && fits++ >= room) problem = `Over the ${subnetLimit}-subnet limit`;
      return { ...row, problem, duplicate: duplicate || problem?.startsWith("Over") === true };
    });
  }, [text, existing, room, subnetLimit]);
  const ready = rows.filter((row) => !row.problem);

  async function load(file: File | undefined) {
    if (!file) return;
    setResult(null);
    setError(null);
    setFileName(file.name);
    setText(await file.text());
  }

  async function run() {
    setBusy(true);
    setError(null);
    try {
      setResult(await onImport(ready.map(({ cidr, name, vlan }) => ({ cidr, name, vlan }))));
      setText("");
      setFileName(null);
    } catch (err) {
      setError(friendlyError(err, "The import failed."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title="Import networks"
      actions={
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {result ? (
          <div className="rounded-md border border-up/30 bg-up/10 px-3 py-2.5 text-sm">
            <p className="font-medium text-up">
              Added {result.added} {result.added === 1 ? "network" : "networks"}.
            </p>
            {result.skipped.length > 0 ? (
              <ul className="mt-1.5 space-y-0.5 text-xs text-muted">
                {result.skipped.slice(0, 20).map((skip, index) => (
                  <li key={`${skip.cidr}-${index}`}>
                    <span className="font-mono">{skip.cidr}</span>: {skip.reason}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInput}
            type="file"
            accept=".csv,.tsv,.txt,text/csv,text/plain"
            className="sr-only"
            onChange={(event) => {
              void load(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => fileInput.current?.click()}
          >
            <Upload aria-hidden="true" />
            Choose a CSV file
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => downloadText("ipam-import-example.csv", EXAMPLE, "text/csv")}
          >
            <Download aria-hidden="true" />
            Download an example
          </Button>
          {fileName ? <span className="text-xs text-muted">Loaded {fileName}</span> : null}
        </div>

        <div className="flex flex-col gap-1.5">
          <Textarea
            aria-label="Networks to import"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setResult(null);
              setFileName(null);
            }}
            rows={8}
            spellCheck={false}
            placeholder={"10.10.0.0/24, Servers, 10\n10.10.1.0/24, Printers, 20"}
          />
          <p className="text-xs leading-relaxed text-muted">
            One network per line: network, name, VLAN. Commas, tabs and spaces all work, so you can
            paste straight from a spreadsheet. A header row (network, name, vlan) is fine and its
            columns can be in any order. Networks are placed under the one that contains them.
          </p>
        </div>

        {rows.length > 0 ? (
          <div className="overflow-hidden rounded-md border border-border">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-raised/50 px-3 py-2 text-sm">
              <span className="text-muted">
                <span className="font-semibold text-fg">{ready.length}</span> ready
                {rows.length - ready.length > 0 ? (
                  <>
                    {" · "}
                    <span className="font-semibold text-fg">{rows.length - ready.length}</span> will
                    be skipped
                  </>
                ) : null}
              </span>
            </div>
            <div className={cn(tableWrap, "max-h-72 overflow-y-auto")}>
              <table className="w-full text-left text-sm">
                <thead className={cn(tableHead, "sticky top-0 bg-surface")}>
                  <tr>
                    <th className={th}>Line</th>
                    <th className={th}>Network</th>
                    <th className={th}>Name</th>
                    <th className={th}>VLAN</th>
                    <th className={th}>Result</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 300).map((row) => (
                    <tr key={`${row.line}-${row.cidr}`} className={tr}>
                      <td className={cn(td, "tabular-nums text-muted")}>{row.line}</td>
                      <td className={cn(td, "font-mono text-fg")}>{row.cidr || "—"}</td>
                      <td className={cn(td, "text-fg")}>{row.name || "—"}</td>
                      <td className={cn(td, "font-mono text-muted")}>{row.vlan || "—"}</td>
                      <td className={td}>
                        {row.problem ? (
                          <Status kind={row.duplicate ? "idle" : "down"}>{row.problem}</Status>
                        ) : (
                          <Status kind="up">Ready</Status>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {rows.length > 300 ? (
              <p className="border-t border-border px-3 py-2 text-xs text-muted">
                Showing the first 300 of {rows.length} rows.
              </p>
            ) : null}
          </div>
        ) : null}

        {error ? (
          <p className="rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down">
            {error}
          </p>
        ) : null}

        <div className="flex gap-2">
          <Button
            type="button"
            disabled={busy || ready.length === 0}
            whyDisabled={!busy && "Nothing to import yet: paste or upload a list first."}
            onClick={() => void run()}
          >
            {busy
              ? "Importing…"
              : `Import ${ready.length} ${ready.length === 1 ? "network" : "networks"}`}
          </Button>
        </div>
      </div>
    </Panel>
  );
}
