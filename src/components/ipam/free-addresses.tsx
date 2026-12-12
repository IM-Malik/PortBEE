import { Check, ChevronRight, Copy, Download } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { downloadText, today } from "@/lib/ipam/download";
import { fmt } from "@/lib/ipam/format";
import { ipOrder } from "@/lib/ipam/stats";
import { cn } from "@/lib/utils";

type Run = { first: string; last: string; ips: string[] };

const SHOW_RUNS = 6;

/** Free addresses next to each other become one run: 10.22.43.65 – 10.22.43.100. */
function runsOf(ips: string[]): Run[] {
  const runs: Run[] = [];
  for (const ip of [...ips].sort((a, b) => ipOrder(a) - ipOrder(b))) {
    const last = runs[runs.length - 1];
    if (last && ipOrder(ip) === ipOrder(last.last) + 1) {
      last.last = ip;
      last.ips.push(ip);
    } else {
      runs.push({ first: ip, last: ip, ips: [ip] });
    }
  }
  return runs;
}

/** 10.22.43.65 → "10.22.43." and "65", so the part that changes stands out. */
function split(ip: string) {
  const dot = ip.lastIndexOf(".");
  return [ip.slice(0, dot + 1), ip.slice(dot + 1)] as const;
}

/**
 * The free addresses of a scanned network as ranges, each one openable to its addresses.
 * Clicking an address opens it above, where it can be reserved or given a note.
 */
export function FreeAddresses({
  ips,
  cidr,
  selected,
  onSelect,
}: {
  ips: string[];
  cidr: string;
  selected: string | null;
  onSelect: (ip: string) => void;
}) {
  const runs = useMemo(() => runsOf(ips), [ips]);
  // A single range starts open; several start closed so the list stays short.
  const [open, setOpen] = useState<Record<string, boolean>>(() =>
    runs.length === 1 ? { [runs[0].first]: true } : {},
  );
  const [expanded, setExpanded] = useState(false);
  const [allRuns, setAllRuns] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  if (ips.length === 0) return null;
  const shown = allRuns ? runs : runs.slice(0, SHOW_RUNS);
  const biggest = Math.max(...runs.map((run) => run.ips.length));

  async function copy(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied((value) => (value === key ? null : value)), 1500);
    } catch {
      // Clipboard blocked (plain http): the download still works.
    }
  }

  return (
    <section className="mt-6" aria-label="Free addresses">
      <div
        className={cn("flex flex-wrap items-center justify-between gap-2", expanded && "mb-2.5")}
      >
        <h3 className="text-sm font-semibold text-fg">
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            aria-expanded={expanded}
            className="flex items-baseline gap-2 rounded text-left hover:text-accent"
          >
            <ChevronRight
              className={cn(
                "size-4 self-center text-muted transition-transform",
                expanded && "rotate-90",
              )}
              aria-hidden="true"
            />
            Free addresses
            <span className="text-xs font-normal text-muted">
              {fmt(ips.length)} in {fmt(runs.length)} {runs.length === 1 ? "range" : "ranges"}
            </span>
          </button>
        </h3>
        <div className="flex gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => void copy("all", ips.join("\n"))}
          >
            {copied === "all" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            {copied === "all" ? "Copied" : "Copy all"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() =>
              downloadText(
                `free-${cidr.replace("/", "_")}-${today()}.txt`,
                ips.join("\n") + "\n",
                "text/plain",
              )
            }
          >
            <Download aria-hidden="true" />
            Download
          </Button>
        </div>
      </div>

      {expanded ? (
        <>
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
            {shown.map((run) => {
              const key = run.first;
              const isOpen = Boolean(open[key]);
              const single = run.ips.length === 1;
              return (
                <li key={key} className="bg-surface">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3.5 py-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        single
                          ? onSelect(run.first)
                          : setOpen((prev) => ({ ...prev, [key]: !isOpen }))
                      }
                      aria-expanded={single ? undefined : isOpen}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      {single ? (
                        <span className="size-4 shrink-0" aria-hidden="true" />
                      ) : (
                        <ChevronRight
                          className={cn(
                            "size-4 shrink-0 text-muted transition-transform",
                            isOpen && "rotate-90",
                          )}
                          aria-hidden="true"
                        />
                      )}
                      <span className="font-mono text-[13px] text-fg">
                        {run.first}
                        {single ? null : (
                          <>
                            <span className="px-1.5 text-faint">–</span>
                            {run.last}
                          </>
                        )}
                      </span>
                    </button>
                    <span className="flex w-40 items-center gap-2.5">
                      <span
                        className="h-1.5 flex-1 overflow-hidden rounded-full bg-raised"
                        aria-hidden="true"
                      >
                        <span
                          className="block h-full rounded-full bg-up/70"
                          style={{ width: `${Math.max(4, (run.ips.length / biggest) * 100)}%` }}
                        />
                      </span>
                      <span className="w-16 shrink-0 text-right text-xs tabular-nums text-muted">
                        {fmt(run.ips.length)} {single ? "address" : "free"}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void copy(key, single ? run.first : `${run.first} - ${run.last}`)
                      }
                      className="rounded p-1 text-muted hover:bg-raised hover:text-fg"
                      aria-label={`Copy ${single ? run.first : `${run.first} to ${run.last}`}`}
                      title="Copy"
                    >
                      {copied === key ? (
                        <Check className="size-3.5 text-up" aria-hidden="true" />
                      ) : (
                        <Copy className="size-3.5" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  {isOpen && !single ? (
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-1.5 border-t border-border bg-raised/40 px-3.5 py-3">
                      {run.ips.map((ip) => {
                        const [head, tail] = split(ip);
                        return (
                          <button
                            key={ip}
                            type="button"
                            onClick={() => onSelect(ip)}
                            title="Open this address to reserve it or add a note"
                            className={cn(
                              "rounded-md border px-2 py-1 text-left font-mono text-xs transition-colors",
                              selected === ip
                                ? "border-accent bg-accent-soft"
                                : "border-border bg-surface hover:border-accent",
                            )}
                          >
                            <span className="text-faint">{head}</span>
                            <span className="font-semibold text-fg">{tail}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {runs.length > SHOW_RUNS ? (
            <button
              type="button"
              onClick={() => setAllRuns((value) => !value)}
              className="mt-2 text-sm font-medium text-accent hover:text-accent-hover"
            >
              {allRuns ? "Show fewer ranges" : `Show all ${fmt(runs.length)} ranges`}
            </button>
          ) : null}
          <p className="mt-2 text-xs text-muted">Click an address to reserve it or add a note.</p>
        </>
      ) : null}
    </section>
  );
}
