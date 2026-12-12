import { ChevronRight, Star } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Panel } from "@/components/ui/panel";
import { TargetBar } from "@/components/target-bar";
import { Status, Tally } from "@/components/ui/status";
import { tableHead, tableWrap, td, th, tr } from "@/components/ui/table";
import { lockedIpsOf } from "@/lib/devices/picker";
import { announceFavoritesChanged, onFavoritesChanged } from "@/lib/favorites/changed";
import { addFavoritePort, listFavorites } from "@/lib/favorites/functions";
import { portKey } from "@/lib/favorites/logic";
import { AdvancedSection } from "@/components/advanced-section";
import { findMacOnSwitches } from "@/lib/macfind/functions";
import { useAdvanced } from "@/lib/license/use-advanced";
import { SWITCH_CHOICES, SWITCHES_AT_ONCE } from "@/lib/macfind/types";
import { isCancelled } from "@/lib/cancelled";
import { useSwitchLogin } from "@/lib/macfind/use-login";
import { useInventory } from "@/lib/devices/use-inventory";
import { formatSwitchLine } from "@/lib/switches/parse";
import { supports } from "@/lib/vendors/catalog";
import { useCan } from "@/lib/users/me";
import { useVendors } from "@/lib/oui/use-vendors";
import { formatMacLine } from "@/lib/mac/format";
import { sendToFormatter } from "@/lib/mac/handoff";
import type { MacHit, SwitchSearch } from "@/lib/macfind/types";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";

// The results table has seven columns, so its cells use a little less padding than other tables
// to fit next to the setup panel without scrolling sideways.
const tdTight = "px-2 py-2.5";
const thTight = "px-2 py-2.5 font-medium whitespace-nowrap";

const AT_ONCE_KEY = "portbee.mac-lookup-at-once";

export function MacFindPanel() {
  const [macs, setMacs] = useState("");
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<SwitchSearch[] | null>(null);
  const [searched, setSearched] = useState<string[]>([]);
  // Lets Cancel stop a search that is waiting on the switches.
  const abort = useRef<AbortController | null>(null);
  // Opens the switches or login panel of the bar above, from the Find MACs button.
  const openPicker = useRef<((which: "devices" | "login") => void) | null>(null);
  const [cancelled, setCancelled] = useState(false);

  // Switch IPs ticked for the next search. Every switch is ticked at first.
  const [selected, setSelected] = useState<string[]>([]);
  const login = useSwitchLogin();
  // Labelling a port adds a favourite.
  const canEdit = useCan("favorites", "manage");
  // The device inventory (edited on the Devices page). New switches are ticked; removed ones are unticked.
  const known = useRef<Set<string> | null>(null);
  const inventory = useInventory((next) => {
    const nextIps = next.devices
      .filter((device) => supports(device.vendor, "macLookup"))
      .map((device) => device.ip);
    const before = known.current;
    known.current = new Set(nextIps);
    setSelected((prev) => {
      if (before === null) return nextIps;
      const kept = prev.filter((ip) => nextIps.includes(ip));
      return [...kept, ...nextIps.filter((ip) => !before.has(ip) && !kept.includes(ip))];
    });
  });
  const view = inventory.view;
  const locked = view ? lockedIpsOf(view) : new Set<string>();
  const switches = (view?.devices ?? []).filter((device) => supports(device.vendor, "macLookup"));
  // Switches over the license limit are never searched.
  const chosen = switches.filter(
    (device) => !locked.has(device.ip) && selected.includes(device.ip),
  );
  const selectedCount = chosen.length;
  const [savedPorts, setSavedPorts] = useState<Set<string>>(new Set());
  const [savingPort, setSavingPort] = useState<string | null>(null);
  // The port that is being given a label right now, and what has been typed so far.
  const [labeling, setLabeling] = useState<string | null>(null);
  const [labelDraft, setLabelDraft] = useState("");

  const seesFavorites = useCan("favorites", "view");
  useEffect(() => {
    // Without access to Favourite Ports, there is nothing to mark (and nothing to ask the server).
    if (!seesFavorites) return;
    const load = () =>
      void listFavorites()
        .then((rows) => setSavedPorts(new Set(rows.map((row) => portKey(row.switchIp, row.port)))))
        .catch(() => undefined);
    load();
    return onFavoritesChanged(load);
  }, [seesFavorites]);

  async function saveFavorite(hit: MacHit, label: string) {
    const key = portKey(hit.switchIp, hit.port);
    setSavingPort(key);
    try {
      await addFavoritePort({
        data: {
          switchIp: hit.switchIp,
          switchName: hit.switchName,
          port: hit.port,
          mac: hit.mac,
          label: label.trim(),
        },
      });
      setSavedPorts((prev) => new Set(prev).add(key));
      setLabeling(null);
      setLabelDraft("");
      announceFavoritesChanged();
    } catch (err) {
      setError(friendlyError(err, "Could not save the port"));
    } finally {
      setSavingPort(null);
    }
  }

  // Advanced settings: how many switches are asked at the same time (remembered in this browser).
  const advanced = useAdvanced();
  const [atOnce, setAtOnce] = useState<number>(SWITCHES_AT_ONCE);
  useEffect(() => {
    try {
      const saved = Number(window.localStorage.getItem(AT_ONCE_KEY));
      if ((SWITCH_CHOICES as readonly number[]).includes(saved)) setAtOnce(saved);
    } catch {
      // Storage blocked: the usual number.
    }
  }, []);
  function chooseAtOnce(next: number) {
    setAtOnce(next);
    try {
      window.localStorage.setItem(AT_ONCE_KEY, String(next));
    } catch {
      // Not remembered: fine.
    }
  }

  async function search() {
    // The bar only offers the search once switches and a login are chosen; checked again here.
    if (!login.ready || selectedCount === 0) return;
    const controller = new AbortController();
    abort.current = controller;
    setSearching(true);
    setCancelled(false);
    setError(null);
    setResults(null);
    try {
      const found = await findMacOnSwitches({
        data: {
          macs,
          ...login.send,
          switches: chosen.map(formatSwitchLine),
          ...(advanced ? { atOnce: atOnce as (typeof SWITCH_CHOICES)[number] } : {}),
        },
        signal: controller.signal,
      });
      setSearched(listMacs(macs));
      setResults(found.switches);
    } catch (err) {
      if (isCancelled(err, controller.signal)) setCancelled(true);
      else
        setError(
          friendlyError(
            err,
            "Could not search the switches. Check they are reachable and the login is right, then try again.",
          ),
        );
    } finally {
      abort.current = null;
      setSearching(false);
    }
  }

  // Found MACs stay in the order they were typed, then grouped under their switch.
  const orderOf = new Map(searched.map((mac, index) => [mac, index]));
  // A MAC can appear in more than one place: live on one port and still written into another
  // port's config (it moved). Every place is listed, with the live one first.
  const accessByMac = new Map<string, MacHit[]>();
  for (const row of results ?? []) {
    for (const hit of row.hits) {
      if (hit.kind !== "access") continue;
      accessByMac.set(hit.mac, [...(accessByMac.get(hit.mac) ?? []), hit]);
    }
  }
  for (const list of accessByMac.values())
    list.sort((a, b) => Number(a.source === "config") - Number(b.source === "config"));
  const found = searched.flatMap((mac, index) =>
    (accessByMac.get(mac) ?? []).map((hit) => ({ index: index + 1, mac, hit })),
  );
  const hasConfigOnly = found.some((row) => row.hit.source === "config");
  const groups = [...new Map(found.map((row) => [row.hit.switchIp, row.hit])).values()]
    .map((hit) => ({
      switchName: hit.switchName,
      switchIp: hit.switchIp,
      hits: found
        .filter((row) => row.hit.switchIp === hit.switchIp)
        .sort((a, b) => (orderOf.get(a.mac) ?? 0) - (orderOf.get(b.mac) ?? 0)),
    }))
    .sort(
      (a, b) => (orderOf.get(a.hits[0]?.mac ?? "") ?? 0) - (orderOf.get(b.hits[0]?.mac ?? "") ?? 0),
    );
  const uplinks = results?.flatMap((row) => row.hits.filter((hit) => hit.kind === "uplink")) ?? [];
  const failed = results?.filter((row) => !row.ok) ?? [];
  const noMatch = results?.filter((row) => row.ok && row.hits.length === 0) ?? [];
  const foundCount = new Set(found.map((row) => row.mac)).size;
  const notFound = searched.filter((mac) => !accessByMac.has(mac));

  // Every valid MAC currently typed in the box, so its manufacturer can be shown before and after searching.
  const typed = useMemo(() => listMacs(macs, 200), [macs]);
  const vendorOf = useVendors([...found.map((row) => row.mac), ...typed]);

  const inputLines = useRef<HTMLTextAreaElement>(null);
  const inputNumbers = useRef<HTMLDivElement>(null);
  const lineCount = Math.max(macs.split("\n").length, 1);
  return (
    <div className="flex flex-col gap-5">
      <TargetBar
        noun={{ one: "switch", many: "switches" }}
        view={view}
        loadError={inventory.error}
        selected={selected}
        onSelect={setSelected}
        chosen={selectedCount}
        total={switches.length}
        foldKey="macLookup"
        include={(device) => supports(device.vendor, "macLookup")}
        login={login}
        pickerRef={openPicker}
        note={cancelled ? "Search cancelled. The switch connections were closed." : null}
      />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
        <div className="flex flex-col gap-5">
          <Panel title="MAC addresses">
            <div className="flex flex-col gap-3">
              <div className="relative overflow-hidden rounded-md border border-field bg-surface focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25">
                <div
                  ref={inputNumbers}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 left-0 w-9 overflow-hidden border-r border-border bg-raised/60 py-2.5 text-right font-mono text-sm leading-relaxed text-muted"
                >
                  {Array.from({ length: lineCount }, (_, index) => (
                    <div key={index} className="px-1.5">
                      {index + 1}
                    </div>
                  ))}
                </div>
                <textarea
                  ref={inputLines}
                  aria-label="MAC addresses to find"
                  value={macs}
                  onChange={(event) => setMacs(event.target.value)}
                  onScroll={() => {
                    if (inputNumbers.current && inputLines.current) {
                      inputNumbers.current.scrollTop = inputLines.current.scrollTop;
                    }
                  }}
                  placeholder="One MAC per line"
                  spellCheck={false}
                  rows={lineCount}
                  className="w-full resize-y bg-transparent py-2.5 pl-12 pr-3 font-mono text-sm leading-relaxed text-fg outline-none placeholder:text-faint"
                />
              </div>
              <p className="text-xs leading-relaxed text-muted">One per line, in any format.</p>
              {/* Find MACs, Format, and Cancel (only while searching; its place is kept so nothing moves). */}
              <div className="grid grid-cols-3 gap-2">
                <Button
                  type="button"
                  onClick={() => {
                    // Switches or the login still missing: open that part of the bar above.
                    if (selectedCount === 0) openPicker.current?.("devices");
                    else if (!login.ready) openPicker.current?.("login");
                    else void search();
                  }}
                  disabled={searching || !macs.trim()}
                  aria-describedby="find-macs-why"
                  className="px-2"
                >
                  {searching ? "Searching…" : "Find MACs"}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  className="px-2"
                  onClick={() => sendToFormatter(macs)}
                  disabled={!macs.trim()}
                >
                  Format
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => abort.current?.abort()}
                  className={cn("px-2", !searching && "invisible")}
                  aria-hidden={!searching || undefined}
                  tabIndex={searching ? undefined : -1}
                >
                  Cancel
                </Button>
              </div>
              {macs.trim() && !searching && (selectedCount === 0 || !login.ready) ? (
                <p id="find-macs-why" className="text-xs text-idle">
                  {selectedCount === 0
                    ? "Choose switches in the bar above first."
                    : "Add the login in the bar above first."}
                </p>
              ) : null}
              <AdvancedSection
                summary={`${advanced ? atOnce : SWITCHES_AT_ONCE} ${(advanced ? atOnce : SWITCHES_AT_ONCE) === 1 ? "switch" : "switches"} at once`}
                locked={`Switches at once: ask up to 20 switches at the same time on large networks (the Community edition asks ${SWITCHES_AT_ONCE}).`}
              >
                <div className="flex flex-col gap-1.5">
                  <span className="text-[13px] font-medium text-fg">Switches asked at once</span>
                  <div
                    className="flex flex-wrap gap-1.5"
                    role="radiogroup"
                    aria-label="Switches asked at once"
                  >
                    {SWITCH_CHOICES.map((choice) => (
                      <button
                        key={choice}
                        type="button"
                        role="radio"
                        aria-checked={atOnce === choice}
                        disabled={searching}
                        onClick={() => chooseAtOnce(choice)}
                        className={cn(
                          "min-w-10 rounded-md border px-2.5 py-1 text-sm tabular-nums",
                          atOnce === choice
                            ? "border-accent bg-accent-soft font-medium text-fg"
                            : "border-border text-muted hover:text-fg",
                        )}
                      >
                        {choice}
                      </button>
                    ))}
                  </div>
                  <p className="text-xs leading-relaxed text-muted">
                    More is quicker on a big network, but each one is an SSH session on the PortBee
                    server and the switches. Uplinks and trunks are always skipped when finding the
                    access port.
                  </p>
                </div>
              </AdvancedSection>
            </div>
          </Panel>
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          <Panel title="Ports found" bodyClassName="p-0">
            {error ? (
              <p className="m-4 rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down">
                {error}
              </p>
            ) : null}

            {!results && !error ? (
              <Empty title="No results yet">
                Paste MAC addresses on the left and press Find MACs. Results are grouped by switch,
                in the order you entered them.
              </Empty>
            ) : null}

            {results ? (
              <div className="divide-y divide-border">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
                  <Tally kind="up" count={foundCount}>
                    Found
                  </Tally>
                  <Tally kind="idle" count={notFound.length}>
                    Not found
                  </Tally>
                  {groups.length > 0 ? (
                    <span className="text-sm text-muted">
                      on {groups.length} switch{groups.length === 1 ? "" : "es"}
                    </span>
                  ) : null}
                </div>

                {groups.length === 0 ? (
                  <Empty title="No access port found">
                    The addresses were not seen on a port such as Gi1/0/1.
                  </Empty>
                ) : null}

                {groups.map((group) => (
                  <details key={group.switchIp} open className="group">
                    <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-x-3 gap-y-1 bg-raised/50 px-4 py-2.5">
                      <span className="flex flex-wrap items-baseline gap-x-2.5">
                        <ChevronRight
                          className="size-4 text-muted transition-transform group-open:rotate-90"
                          aria-hidden="true"
                        />
                        <span className="text-sm font-semibold text-fg">{group.switchName}</span>
                        <span className="font-mono text-xs text-muted">{group.switchIp}</span>
                      </span>
                      <span className="text-xs text-muted">
                        {new Set(group.hits.map((row) => row.mac)).size} MAC
                        {new Set(group.hits.map((row) => row.mac)).size === 1 ? "" : "s"}
                      </span>
                    </summary>
                    <div className={tableWrap}>
                      <table className="w-full text-left text-sm">
                        <thead className={tableHead}>
                          <tr>
                            <th className={thTight}>#</th>
                            <th className={thTight}>MAC</th>
                            <th className={thTight}>Vendor</th>
                            <th className={thTight}>Port</th>
                            <th className={thTight}>VLAN</th>
                            <th className={thTight}>Seen</th>
                            <th className={`${thTight} text-right`}>
                              <span className="sr-only">Favourite</span>
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {group.hits.map((row) => (
                            <Fragment key={`${row.mac}-${row.hit.port}`}>
                              <tr className={tr}>
                                <td className={`${tdTight} tabular-nums text-muted`}>
                                  {row.index}
                                </td>
                                <td className={`${tdTight} font-mono text-fg`}>{row.mac}</td>
                                <td className={`${tdTight} text-muted`}>
                                  {vendorOf(row.mac) ?? "—"}
                                </td>
                                <td className={`${tdTight} font-mono font-medium text-fg`}>
                                  {row.hit.port}
                                </td>
                                <td className={`${tdTight} font-mono text-muted`}>
                                  {row.hit.vlan}
                                </td>
                                <td className={`${tdTight} whitespace-nowrap`}>
                                  <span
                                    title={
                                      row.hit.source === "config"
                                        ? `Written in this port's port-security config (${row.hit.configType ?? "static"}), but not in the switch's address table right now`
                                        : row.hit.source === "both"
                                          ? `In the address table and in this port's port-security config (${row.hit.configType ?? "static"})`
                                          : "In the switch's address table right now"
                                    }
                                  >
                                    {row.hit.source === "config" ? (
                                      <Status kind="idle">Config only</Status>
                                    ) : row.hit.source === "both" ? (
                                      <Status kind="up">Live + config</Status>
                                    ) : (
                                      <Status kind="up">Live</Status>
                                    )}
                                  </span>
                                </td>
                                <td className={`${tdTight} whitespace-nowrap text-right`}>
                                  {savedPorts.has(portKey(row.hit.switchIp, row.hit.port)) ? (
                                    <span className="inline-flex items-center gap-1.5 px-2.5 text-[13px] text-muted">
                                      <Star className="size-4 fill-current" aria-hidden="true" />
                                      Saved
                                    </span>
                                  ) : !canEdit ? null : labeling ===
                                    portKey(row.hit.switchIp, row.hit.port) ? (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      onClick={() => setLabeling(null)}
                                    >
                                      Cancel
                                    </Button>
                                  ) : (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      onClick={() => {
                                        setLabeling(portKey(row.hit.switchIp, row.hit.port));
                                        setLabelDraft("");
                                      }}
                                      aria-label={`Save ${row.hit.port} on ${row.hit.switchName} to favourites`}
                                      title="Save this port to Favourite Ports"
                                      className="px-2"
                                    >
                                      <Star aria-hidden="true" />
                                      Save
                                    </Button>
                                  )}
                                </td>
                              </tr>
                              {labeling === portKey(row.hit.switchIp, row.hit.port) ? (
                                <tr className="border-t border-border bg-raised/40">
                                  <td colSpan={7} className="px-4 py-3">
                                    <form
                                      className="flex flex-wrap items-center gap-2"
                                      onSubmit={(event) => {
                                        event.preventDefault();
                                        if (labelDraft.trim())
                                          void saveFavorite(row.hit, labelDraft);
                                      }}
                                    >
                                      <span className="text-[13px] font-medium text-fg">
                                        Label for {row.hit.port} on {row.hit.switchName}
                                      </span>
                                      <Input
                                        autoFocus
                                        value={labelDraft}
                                        onChange={(event) => setLabelDraft(event.target.value)}
                                        onKeyDown={(event) => {
                                          if (event.key === "Escape") setLabeling(null);
                                        }}
                                        maxLength={80}
                                        placeholder="e.g. Lobby camera"
                                        aria-label={`Label for ${row.hit.port} on ${row.hit.switchName}`}
                                        className="h-8 min-w-0 flex-1 basis-56"
                                      />
                                      <Button
                                        type="submit"
                                        size="sm"
                                        disabled={
                                          !labelDraft.trim() ||
                                          savingPort === portKey(row.hit.switchIp, row.hit.port)
                                        }
                                      >
                                        Save
                                      </Button>
                                    </form>
                                  </td>
                                </tr>
                              ) : null}
                            </Fragment>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </details>
                ))}

                {hasConfigOnly ? (
                  <p className="border-t border-border px-4 py-3 text-xs leading-relaxed text-muted">
                    Config only: the MAC is saved in that port's port-security config but is not in
                    the switch's address table right now. The device is probably switched off, or it
                    has moved.
                  </p>
                ) : null}

                {results
                  ?.filter((row) => row.ok && row.configNote)
                  .map((row) => (
                    <p
                      key={`note-${row.switchIp}`}
                      className="border-t border-border px-4 py-3 text-xs leading-relaxed text-muted"
                    >
                      <span className="font-medium text-fg">{row.switchName}:</span>{" "}
                      {row.configNote}
                    </p>
                  ))}

                {notFound.length > 0 ? (
                  <section className="px-4 py-3">
                    <h3 className="mb-2 text-sm font-semibold text-fg">
                      Not found on an access port
                    </h3>
                    <ul className="flex flex-wrap gap-2">
                      {notFound.map((mac) => (
                        <li
                          key={mac}
                          className="rounded bg-raised px-2 py-1 font-mono text-xs text-fg"
                        >
                          {(orderOf.get(mac) ?? 0) + 1}. {mac}
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}

                {uplinks.length > 0 ? (
                  <details className="px-4 py-3 text-sm text-muted">
                    <summary className="select-none font-medium text-fg">
                      Also seen on {uplinks.length} uplink{uplinks.length === 1 ? "" : "s"}
                    </summary>
                    <div className="mt-2 flex flex-col gap-1">
                      {uplinks.map((hit) => (
                        <p key={`${hit.mac}-${hit.switchIp}-${hit.port}`} className="font-mono">
                          {hit.mac} {hit.switchName} {hit.switchIp} {linkType(hit.port)}
                        </p>
                      ))}
                    </div>
                  </details>
                ) : null}

                {noMatch.length > 0 ? (
                  <p className="px-4 py-3 text-sm text-muted">
                    Searched with no match: {noMatch.map((row) => row.switchName).join(", ")}
                  </p>
                ) : null}

                {failed.length > 0 ? (
                  <div className="px-4 py-3">
                    <p className="mb-1.5 text-sm font-medium text-down">
                      {failed.length} switch{failed.length === 1 ? "" : "es"} could not be searched
                    </p>
                    <ul className="flex flex-col gap-1 text-sm text-muted">
                      {failed.map((row) => (
                        <li key={row.switchIp} className="font-mono text-[13px]">
                          {row.switchName} {row.switchIp}: {row.error}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : null}
          </Panel>

          {typed.length > 0 ? (
            <Panel title="Manufacturers" bodyClassName="p-0">
              <div className={tableWrap}>
                <table className="w-full text-left text-sm">
                  <thead className={tableHead}>
                    <tr>
                      <th className={th}>MAC</th>
                      <th className={th}>Manufacturer</th>
                    </tr>
                  </thead>
                  <tbody>
                    {typed.map((mac) => (
                      <tr key={mac} className={tr}>
                        <td className={`${td} font-mono text-fg`}>{mac}</td>
                        <td className={`${td} text-fg`}>
                          {vendorOf(mac) ?? (
                            <span className="text-muted">
                              {vendorOf(mac) === undefined ? "Looking up…" : "Unknown"}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="border-t border-border px-4 py-2.5 text-xs text-muted">
                Looked up offline from the IEEE registry. Randomised (private) addresses have no
                manufacturer.
              </p>
            </Panel>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** The MACs the server will search for: valid, in Cisco form, no repeats, at most 40. */
function listMacs(input: string, limit = 40): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const piece of input.split(/[\s,;]+/)) {
    const cisco = formatMacLine(piece, "cisco", false);
    if (cisco.replace(/\./g, "").length !== 12 || seen.has(cisco)) continue;
    seen.add(cisco);
    out.push(cisco);
    if (out.length >= limit) break;
  }
  return out;
}

function linkType(port: string): string {
  const value = port.trim();
  const lower = value.toLowerCase();
  const numbered = (label: string, rest: string) => {
    const id = rest.replace(/^[^0-9]*/, "");
    return id ? `${label} ${id}` : label;
  };
  if (lower.startsWith("port-channel"))
    return numbered("port-channel", value.slice("port-channel".length));
  if (lower.startsWith("po")) return numbered("port-channel", value.slice(2));
  if (lower.startsWith("twentyfivegigabitethernet"))
    return numbered("25-gig", value.slice("twentyfivegigabitethernet".length));
  if (lower.startsWith("twe")) return numbered("25-gig", value.slice(3));
  if (lower.startsWith("tengigabitethernet"))
    return numbered("10-gig", value.slice("tengigabitethernet".length));
  if (lower.startsWith("te")) return numbered("10-gig", value.slice(2));
  if (lower.startsWith("hundredgigabitethernet"))
    return numbered("100-gig", value.slice("hundredgigabitethernet".length));
  if (lower.startsWith("hu")) return numbered("100-gig", value.slice(2));
  if (lower.startsWith("fortygigabitethernet"))
    return numbered("40-gig", value.slice("fortygigabitethernet".length));
  if (lower.startsWith("fo")) return numbered("40-gig", value.slice(2));
  if (lower.startsWith("vlan")) return numbered("vlan", value.slice(4));
  if (lower.startsWith("vl")) return numbered("vlan", value.slice(2));
  return value;
}
