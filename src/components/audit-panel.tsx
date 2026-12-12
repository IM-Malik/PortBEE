import { FileDown, History, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Panel } from "@/components/ui/panel";
import { tableHead, tableWrap, td, th, tr } from "@/components/ui/table";
import { listAudit } from "@/lib/audit/functions";
import { ACTION_NAMES, type AuditEntry } from "@/lib/audit/types";
import { COMMUNITY_AUDIT_DAYS, FEATURES, planFor } from "@/lib/edition";
import { today } from "@/lib/ipam/download";
import { cn } from "@/lib/utils";
import { formatDateTime } from "@/lib/dates";
import { friendlyError } from "@/lib/errors";

const PAGE = 500;

function when(iso: string) {
  return formatDateTime(iso, iso);
}

export function AuditPanel() {
  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [more, setMore] = useState(false);
  const [full, setFull] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setLoading(true);
    void listAudit({ data: { query: applied, limit } })
      .then((result) => {
        setEntries(result.entries);
        setMore(result.more);
        setFull(result.full);
        setError(null);
      })
      .catch((err: unknown) => setError(friendlyError(err, "Could not read the audit log.")))
      .finally(() => setLoading(false));
  }, [applied, limit]);

  async function download() {
    try {
      // Streamed by the server row by row (audit E-8), then saved as one file here.
      const res = await fetch("/api/audit-export", { credentials: "same-origin" });
      if (!res.ok) throw new Error((await res.text()) || "Could not export the audit log.");
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `portbee-audit-${today()}.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(friendlyError(err, "Could not export the audit log."));
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {full === false ? (
        <div className="flex items-start gap-3 rounded-md border border-border bg-raised/60 px-4 py-3 text-sm text-muted">
          <History className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden="true" />
          <div className="leading-relaxed">
            <span className="mr-2 rounded bg-accent-soft px-1.5 py-0.5 text-xs font-medium text-accent">
              {planFor(FEATURES.audit)}
            </span>
            The Community edition shows the last {COMMUNITY_AUDIT_DAYS} days. Older entries are
            kept, and a license in Settings → License shows the whole history.
          </div>
        </div>
      ) : null}
      <Panel
        title="Audit log"
        bodyClassName="p-0"
        actions={
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => void download()}
            disabled={entries.length === 0}
          >
            <FileDown aria-hidden="true" />
            Export CSV
          </Button>
        }
      >
        <form
          className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3"
          onSubmit={(event) => {
            event.preventDefault();
            setLimit(PAGE);
            setApplied(query);
          }}
        >
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by user, action, address or detail"
            aria-label="Filter the audit log"
            className="h-8 min-w-0 flex-1 basis-64"
          />
          <Button type="submit" size="sm" variant="secondary">
            <Search aria-hidden="true" />
            Filter
          </Button>
          {applied ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setQuery("");
                setApplied("");
              }}
            >
              Clear
            </Button>
          ) : null}
        </form>
        {error ? (
          <p className="m-4 rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down">
            {error}
          </p>
        ) : null}
        {entries.length === 0 ? (
          <Empty title={loading ? "Loading…" : applied ? "Nothing matches" : "No events yet"}>
            {applied ? "Try a different filter." : "Sign-ins and changes will show up here."}
          </Empty>
        ) : (
          <div className={cn(tableWrap, "rounded-none border-0")}>
            <table className="w-full text-left text-sm">
              <thead className={tableHead}>
                <tr>
                  <th className={th}>Time</th>
                  <th className={th}>User</th>
                  <th className={th}>Action</th>
                  <th className={th}>Detail</th>
                  <th className={th}>From</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry, index) => (
                  <tr key={`${entry.at}-${index}`} className={tr}>
                    <td className={cn(td, "whitespace-nowrap tabular-nums text-muted")}>
                      {when(entry.at)}
                    </td>
                    <td className={cn(td, "whitespace-nowrap text-fg")}>
                      {entry.user ?? (
                        <span className="text-muted">
                          {entry.action.startsWith("signin") ? "—" : "server"}
                        </span>
                      )}
                    </td>
                    <td
                      className={cn(
                        td,
                        "whitespace-nowrap",
                        entry.action === "signin.fail" ? "text-down" : "text-fg",
                      )}
                    >
                      {ACTION_NAMES[entry.action] ?? entry.action}
                    </td>
                    <td className={cn(td, "max-w-[28rem] break-words text-muted")}>
                      {entry.detail || "—"}
                    </td>
                    <td className={cn(td, "whitespace-nowrap font-mono text-xs text-muted")}>
                      {entry.address ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {more ? (
          <div className="border-t border-border px-4 py-3">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setLimit((value) => value + PAGE)}
              disabled={loading}
            >
              Show older entries
            </Button>
          </div>
        ) : null}
      </Panel>
    </div>
  );
}
