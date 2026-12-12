import {
  ChevronDown,
  ChevronRight,
  Download,
  FileDiff,
  Search,
  Server,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Panel } from "@/components/ui/panel";
import { compareVersions, getVersion, getVersions, removeVersion } from "@/lib/backups/functions";
import { parseBackup } from "@/lib/backups/sections";
import type { DiffLine, SwitchStatus, VersionInfo } from "@/lib/backups/types";
import { downloadText } from "@/lib/ipam/download";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";
import { formatDateTime } from "@/lib/dates";

const message = (err: unknown, fallback: string) => friendlyError(err, fallback);

function when(iso: string | null) {
  return formatDateTime(iso);
}

type Selected = { ip: string; id: string };

/**
 * Every saved backup as a tree (switch → version → command), and the chosen one on the right
 * with a search bar. Available in every edition.
 */
export function BackupBrowser({
  rows,
  canEdit,
  device,
  version,
  onPick,
  onChanged,
}: {
  rows: SwitchStatus[];
  canEdit: boolean;
  /** The device and backup named by the address: opened in the tree (also from the table's Browse button, which names only the device). */
  device: string | null;
  version: string | null;
  /** The device and backup picked (or none), to put in the address. `replace` swaps the history step instead of adding one. */
  onPick: (ip: string | null, id: string | null, replace?: boolean) => void;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [openVersion, setOpenVersion] = useState<Record<string, boolean>>({});
  const [versions, setVersions] = useState<Record<string, VersionInfo[]>>({});
  const [selected, setSelected] = useState<Selected | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [jump, setJump] = useState<{ section: number; at: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  async function loadVersions(ip: string) {
    try {
      const list = await getVersions({ data: { ip } });
      setVersions((prev) => ({ ...prev, [ip]: list }));
      return list;
    } catch (err) {
      setError(message(err, "Could not load versions."));
      return [];
    }
  }

  async function toggleSwitch(ip: string) {
    const next = !open[ip];
    setOpen((prev) => ({ ...prev, [ip]: next }));
    if (next && !versions[ip]) await loadVersions(ip);
  }

  async function select(
    ip: string,
    id: string,
    section: number | null = null,
    fromAddress = false,
  ) {
    setError(null);
    if (selected?.ip !== ip || selected.id !== id) {
      setText(null);
      setSelected({ ip, id });
      if (!fromAddress) onPick(ip, id);
      try {
        setText(await getVersion({ data: { ip, id } }));
      } catch (err) {
        setError(message(err, "Could not open the backup."));
        return;
      }
    }
    setOpenVersion((prev) => ({ ...prev, [`${ip}/${id}`]: true }));
    if (section !== null) setJump({ section, at: Date.now() });
  }

  // The address names a device (and maybe one of its backups), from a link, Back, or the table's
  // Browse button: open that device in the tree and show the backup (the newest when none is named).
  // The address having nothing means nothing is chosen. What the user picks here is put in the
  // address first, so it already matches and nothing is done twice.
  useEffect(() => {
    if (!device) {
      if (selected) {
        setSelected(null);
        setText(null);
      }
      return;
    }
    if (selected?.ip === device && (!version || selected.id === version)) return;
    void (async () => {
      setOpen((prev) => ({ ...prev, [device]: true }));
      const list = versions[device] ?? (await loadVersions(device));
      const wanted = version ? list.find((item) => item.id === version) : list[0];
      if (wanted) await select(device, wanted.id, null, true);
      else if (version) setError("That backup is no longer there.");
      rootRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the address changes
  }, [device, version]);

  // New backups or refreshed copies: reload the open switches.
  const stamp = rows.map((row) => `${row.ip}:${row.versions}:${row.lastChecked}`).join("|");
  useEffect(() => {
    for (const ip of Object.keys(versions)) void loadVersions(ip);
    if (selected) {
      void getVersion({ data: selected })
        .then(setText)
        .catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp]);

  const selectedRow = rows.find((row) => row.ip === selected?.ip) ?? null;
  const selectedList = selected ? (versions[selected.ip] ?? []) : [];
  const selectedIndex = selected ? selectedList.findIndex((v) => v.id === selected.id) : -1;
  const selectedVersion = selectedIndex >= 0 ? selectedList[selectedIndex] : null;
  const previous = selectedIndex >= 0 ? (selectedList[selectedIndex + 1] ?? null) : null;

  async function afterDelete(ip: string) {
    const list = await loadVersions(ip);
    setSelected(list[0] ? { ip, id: list[0].id } : null);
    onPick(list[0] ? ip : null, list[0]?.id ?? null, true);
    setText(list[0] ? await getVersion({ data: { ip, id: list[0].id } }) : null);
    onChanged();
  }

  return (
    <div ref={rootRef} className="scroll-mt-4">
      <Panel title="Browse backups" bodyClassName="p-0">
        {error ? (
          <p className="m-4 rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down">
            {error}
          </p>
        ) : null}
        {rows.every((row) => row.versions === 0) ? (
          <Empty title="No backups yet">
            Back up a device and its saved copies show up here as a tree.
          </Empty>
        ) : (
          <div className="grid min-h-[28rem] grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,300px)_minmax(0,1fr)]">
            <nav
              aria-label="Saved backups"
              className="max-h-[42rem] overflow-y-auto border-b border-border py-2 text-sm lg:border-b-0 lg:border-r"
            >
              <ul role="tree">
                {rows
                  .filter((row) => row.versions > 0)
                  .map((row) => (
                    <li key={row.ip} role="treeitem" aria-expanded={Boolean(open[row.ip])}>
                      <button
                        type="button"
                        onClick={() => void toggleSwitch(row.ip)}
                        className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left hover:bg-raised"
                      >
                        {open[row.ip] ? (
                          <ChevronDown className="size-4 shrink-0 text-muted" />
                        ) : (
                          <ChevronRight className="size-4 shrink-0 text-muted" />
                        )}
                        <Server className="size-4 shrink-0 text-muted" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate font-medium text-fg">
                          {row.name}
                        </span>
                        <span className="text-xs tabular-nums text-faint">{row.versions}</span>
                      </button>
                      {open[row.ip] ? (
                        <ul role="group">
                          {(versions[row.ip] ?? []).map((version, index) => {
                            const key = `${row.ip}/${version.id}`;
                            const isSelected =
                              selected?.ip === row.ip && selected.id === version.id;
                            return (
                              <li
                                key={version.id}
                                role="treeitem"
                                aria-expanded={Boolean(openVersion[key])}
                                aria-selected={isSelected}
                              >
                                <div
                                  className={cn(
                                    "flex items-center",
                                    isSelected && "bg-accent-soft",
                                  )}
                                >
                                  <button
                                    type="button"
                                    aria-label={
                                      openVersion[key] ? "Hide commands" : "Show commands"
                                    }
                                    onClick={() =>
                                      setOpenVersion((prev) => ({ ...prev, [key]: !prev[key] }))
                                    }
                                    className="py-1.5 pl-7 pr-1 text-muted hover:text-fg"
                                  >
                                    {openVersion[key] ? (
                                      <ChevronDown className="size-3.5" />
                                    ) : (
                                      <ChevronRight className="size-3.5" />
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void select(row.ip, version.id)}
                                    className={cn(
                                      "flex min-w-0 flex-1 items-center gap-2 py-1.5 pr-3 text-left",
                                      isSelected ? "text-accent" : "text-fg hover:text-accent",
                                    )}
                                  >
                                    <span className="truncate tabular-nums">
                                      {when(version.at)}
                                    </span>
                                    {index === 0 ? <Badge variant="accent">Newest</Badge> : null}
                                    {version.changed ? (
                                      <span
                                        className="ml-auto size-2 shrink-0 rounded-full bg-idle-led"
                                        title="The config changed since the previous version"
                                      >
                                        <span className="sr-only">Config changed</span>
                                      </span>
                                    ) : null}
                                  </button>
                                </div>
                                {openVersion[key] ? (
                                  <ul role="group">
                                    {(version.commands.length ? version.commands : ["backup"]).map(
                                      (command, section) => (
                                        <li key={`${command}-${section}`} role="treeitem">
                                          <button
                                            type="button"
                                            onClick={() => void select(row.ip, version.id, section)}
                                            className="flex w-full items-center gap-2 py-1 pl-14 pr-3 text-left font-mono text-xs text-muted hover:bg-raised hover:text-fg"
                                          >
                                            <Terminal
                                              className="size-3.5 shrink-0"
                                              aria-hidden="true"
                                            />
                                            <span className="truncate">{command}</span>
                                          </button>
                                        </li>
                                      ),
                                    )}
                                  </ul>
                                ) : null}
                              </li>
                            );
                          })}
                        </ul>
                      ) : null}
                    </li>
                  ))}
              </ul>
            </nav>

            <div className="min-w-0">
              {selected && selectedRow && selectedVersion && text !== null ? (
                <Viewer
                  key={`${selected.ip}/${selected.id}`}
                  text={text}
                  row={selectedRow}
                  version={selectedVersion}
                  previous={previous}
                  jump={jump}
                  canEdit={canEdit}
                  onDeleted={() => void afterDelete(selected.ip)}
                />
              ) : (
                <Empty title={selected ? "Opening…" : "Pick a backup"}>
                  {selected
                    ? null
                    : "Open a device on the left and choose a saved copy, or one of its commands."}
                </Empty>
              )}
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}

type Match = { section: number; line: number; start: number };

function findMatches(sections: { output: string }[], query: string, matchCase: boolean): Match[] {
  if (!query) return [];
  const needle = matchCase ? query : query.toLowerCase();
  const out: Match[] = [];
  sections.forEach((section, s) => {
    section.output.split("\n").forEach((raw, l) => {
      const line = matchCase ? raw : raw.toLowerCase();
      let from = line.indexOf(needle);
      while (from >= 0 && out.length < 5000) {
        out.push({ section: s, line: l, start: from });
        from = line.indexOf(needle, from + needle.length);
      }
    });
  });
  return out;
}

function Viewer({
  text,
  row,
  version,
  previous,
  jump,
  canEdit,
  onDeleted,
}: {
  text: string;
  row: SwitchStatus;
  version: VersionInfo;
  previous: VersionInfo | null;
  jump: { section: number; at: number } | null;
  canEdit: boolean;
  onDeleted: () => void;
}) {
  const parsed = useMemo(() => parseBackup(text), [text]);
  const [query, setQuery] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [onlyMatching, setOnlyMatching] = useState(false);
  const [current, setCurrent] = useState(0);
  const [diff, setDiff] = useState<DiffLine[] | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const matches = useMemo(
    () => findMatches(parsed.sections, query, matchCase),
    [parsed, query, matchCase],
  );
  const matchIndex = useMemo(() => {
    const map = new Map<string, number>();
    matches.forEach((match, i) => map.set(`${match.section}:${match.line}:${match.start}`, i));
    return map;
  }, [matches]);

  useEffect(() => setCurrent(0), [query, matchCase]);

  // Keep the current match in view.
  useEffect(() => {
    if (!matches.length) return;
    scrollRef.current
      ?.querySelector(`[data-match="${current}"]`)
      ?.scrollIntoView({ block: "center" });
  }, [current, matches]);

  // A command was clicked in the tree.
  useEffect(() => {
    if (!jump) return;
    setDiff(null);
    window.requestAnimationFrame(() => {
      const target = scrollRef.current?.querySelector<HTMLElement>(
        `[data-section="${jump.section}"]`,
      );
      if (target && scrollRef.current)
        scrollRef.current.scrollTo({
          top: target.offsetTop - scrollRef.current.offsetTop,
          behavior: "smooth",
        });
    });
  }, [jump]);

  function step(by: number) {
    if (!matches.length) return;
    setCurrent((value) => (value + by + matches.length) % matches.length);
  }

  async function showChanges() {
    if (diff) return setDiff(null);
    if (!previous) return;
    try {
      setDiff(
        await compareVersions({ data: { ip: row.ip, older: previous.id, newer: version.id } }),
      );
    } catch (err) {
      setNote({ ok: false, text: message(err, "Could not compare these two backups. Try again.") });
    }
  }

  async function remove() {
    try {
      await removeVersion({ data: { ip: row.ip, id: version.id } });
      onDeleted();
    } catch (err) {
      setNote({ ok: false, text: message(err, "Could not delete this backup. Try again.") });
    }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-fg">
            {row.name} <span className="font-mono text-xs font-normal text-muted">{row.ip}</span>
          </p>
          <p className="text-xs text-muted">
            Taken {when(version.at)} ·{" "}
            {version.how === "scheduled" ? "scheduled" : `by ${version.by ?? "someone"}`}
            {version.changed === true ? " · config changed since the previous version" : ""}
            {version.changed === false ? " · config unchanged since the previous version" : ""}
            {version.refreshedAt
              ? ` · refreshed ${when(version.refreshedAt)} (config unchanged)`
              : ""}
            <span className="whitespace-nowrap font-mono"> · {version.id}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          {previous ? (
            <Button
              type="button"
              size="sm"
              variant={diff ? "secondary" : "ghost"}
              onClick={() => void showChanges()}
              title="What changed since the previous version"
            >
              <FileDiff aria-hidden="true" />
              {diff ? "Back to backup" : "Changes"}
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() =>
              downloadText(
                `${row.name}-${version.id}.txt`.replace(/[^\w.-]+/g, "_"),
                text,
                "text/plain",
              )
            }
            aria-label="Download"
          >
            <Download aria-hidden="true" />
          </Button>
          {canEdit ? (
            confirm ? (
              <>
                <span className="text-xs text-fg">Delete this version?</span>
                <Button type="button" size="sm" variant="destructive" onClick={() => void remove()}>
                  Delete
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setConfirm(false)}>
                  Keep
                </Button>
              </>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setConfirm(true)}
                aria-label="Delete this version"
              >
                <Trash2 aria-hidden="true" />
              </Button>
            )
          ) : null}
        </div>
        {note ? (
          <p className={cn("w-full text-xs", note.ok ? "text-up" : "text-down")}>{note.text}</p>
        ) : null}
      </div>

      {diff ? (
        <DiffView lines={diff} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 border-b border-border bg-raised/40 px-4 py-2">
            <div className="relative min-w-0 flex-1 basis-56">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-faint"
                aria-hidden="true"
              />
              <Input
                ref={searchRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    step(event.shiftKey ? -1 : 1);
                  }
                  if (event.key === "Escape") setQuery("");
                }}
                placeholder="Search this backup (Enter: next, Shift+Enter: previous)"
                aria-label="Search this backup"
                className="h-8 pl-8 pr-8 font-mono text-[13px]"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-faint hover:text-fg"
                >
                  <X className="size-4" />
                </button>
              ) : null}
            </div>
            <span className="min-w-20 text-xs tabular-nums text-muted" aria-live="polite">
              {query
                ? matches.length
                  ? `${current + 1} of ${matches.length}${matches.length >= 5000 ? "+" : ""}`
                  : "No matches"
                : ""}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={!matches.length}
              onClick={() => step(-1)}
              aria-label="Previous match"
            >
              ↑
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={!matches.length}
              onClick={() => step(1)}
              aria-label="Next match"
            >
              ↓
            </Button>
            <label className="flex items-center gap-1.5 text-xs text-muted">
              <input
                type="checkbox"
                checked={matchCase}
                onChange={(event) => setMatchCase(event.target.checked)}
                className="size-3.5"
              />
              Match case
            </label>
            <label className="flex items-center gap-1.5 text-xs text-muted">
              <input
                type="checkbox"
                checked={onlyMatching}
                onChange={(event) => setOnlyMatching(event.target.checked)}
                className="size-3.5"
              />
              Only matching lines
            </label>
          </div>

          <div
            ref={scrollRef}
            className="relative max-h-[38rem] overflow-auto bg-raised/30 font-mono text-xs leading-relaxed"
          >
            {parsed.sections.map((section, s) => {
              const lines = section.output.split("\n");
              const sectionMatches = query
                ? matches.filter((match) => match.section === s).length
                : 0;
              if (onlyMatching && query && sectionMatches === 0) return null;
              return (
                <section key={`${section.command}-${s}`} data-section={s}>
                  <h4 className="sticky top-0 z-10 flex items-center gap-2 border-y border-border bg-surface/95 px-4 py-1.5 text-[12px] font-semibold text-fg backdrop-blur">
                    <Terminal className="size-3.5 text-muted" aria-hidden="true" />
                    {section.command}
                    {query && sectionMatches ? (
                      <span className="font-sans text-[11px] font-normal text-accent">
                        {sectionMatches} found
                      </span>
                    ) : null}
                  </h4>
                  <div className="py-1">
                    {lines.map((line, l) => {
                      const hits = query
                        ? matches.filter((match) => match.section === s && match.line === l)
                        : [];
                      if (onlyMatching && query && hits.length === 0) return null;
                      return (
                        <div key={l} className="flex">
                          <span className="w-12 shrink-0 select-none pr-3 text-right text-faint">
                            {l + 1}
                          </span>
                          <span className="whitespace-pre-wrap break-all pr-4 text-fg">
                            {hits.length ? (
                              <Highlighted
                                line={line}
                                hits={hits}
                                length={query.length}
                                indexOf={(hit) =>
                                  matchIndex.get(`${hit.section}:${hit.line}:${hit.start}`) ?? -1
                                }
                                current={current}
                              />
                            ) : (
                              line || " "
                            )}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

function Highlighted({
  line,
  hits,
  length,
  indexOf,
  current,
}: {
  line: string;
  hits: Match[];
  length: number;
  indexOf: (hit: Match) => number;
  current: number;
}) {
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const hit of hits) {
    if (hit.start > at) parts.push(line.slice(at, hit.start));
    const index = indexOf(hit);
    parts.push(
      <mark
        key={hit.start}
        data-match={index}
        className={cn(
          "rounded-sm px-0.5 text-fg",
          index === current ? "bg-accent text-accent-fg" : "bg-idle/30",
        )}
      >
        {line.slice(hit.start, hit.start + length)}
      </mark>,
    );
    at = hit.start + length;
  }
  if (at < line.length) parts.push(line.slice(at));
  return <>{parts}</>;
}

/** Changed lines with three lines of context around them. */
export function DiffView({ lines }: { lines: DiffLine[] }) {
  const shown = useMemo(() => {
    const keep = new Set<number>();
    lines.forEach((line, index) => {
      if (line.kind === "same") return;
      for (let n = Math.max(0, index - 3); n <= Math.min(lines.length - 1, index + 3); n++)
        keep.add(n);
    });
    const out: ({ gap: true } | (DiffLine & { gap?: false }))[] = [];
    let last = -1;
    for (const index of [...keep].sort((a, b) => a - b)) {
      if (index > last + 1) out.push({ gap: true });
      out.push(lines[index]);
      last = index;
    }
    return out;
  }, [lines]);

  if (!lines.some((line) => line.kind !== "same")) {
    return <p className="px-4 py-3 text-sm text-muted">No differences in the config.</p>;
  }
  return (
    <div>
      <p className="px-4 pt-2 text-xs text-muted">
        Changes since the previous version (green added, red removed). Clock, logs and counters are
        left out.
      </p>
      <pre className="max-h-[38rem] overflow-auto bg-raised/50 py-2 font-mono text-xs leading-relaxed">
        {shown.map((line, index) =>
          "gap" in line && line.gap ? (
            <div key={index} className="px-4 text-faint">
              ⋯
            </div>
          ) : (
            <div
              key={index}
              className={cn(
                "px-4",
                (line as DiffLine).kind === "add" && "bg-up/10 text-up",
                (line as DiffLine).kind === "del" && "bg-down/10 text-down",
                (line as DiffLine).kind === "same" && "text-muted",
              )}
            >
              {(line as DiffLine).kind === "add"
                ? "+ "
                : (line as DiffLine).kind === "del"
                  ? "- "
                  : "  "}
              {(line as DiffLine).text}
            </div>
          ),
        )}
      </pre>
    </div>
  );
}
