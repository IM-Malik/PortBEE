import { Cable, Check, ChevronRight, Pencil, Server, Star, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { fieldClass, Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { tableHead, tableWrap, td, th, tr } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { announceFavoritesChanged, onFavoritesChanged } from "@/lib/favorites/changed";
import {
  addFavoritePort,
  listFavorites,
  removeFavoritePort,
  updateFavoritePort,
} from "@/lib/favorites/functions";
import type { FavoritePort } from "@/lib/favorites/types";
import { useInventory } from "@/lib/devices/use-inventory";
import { useCan } from "@/lib/users/me";
import { formatDate } from "@/lib/dates";
import { friendlyError } from "@/lib/errors";

type SwitchOption = { ip: string; name: string };

/** "access-1 10.3.20.1" -> { name: "access-1", ip: "10.3.20.1" }. The address is the last word. */
function shortDate(iso: string): string {
  return formatDate(iso, "");
}

export function FavoritesPanel() {
  const [favorites, setFavorites] = useState<FavoritePort[] | null>(null);
  // Switches folded shut in the list.
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  const [switches, setSwitches] = useState<SwitchOption[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [switchIp, setSwitchIp] = useState("");
  const [port, setPort] = useState("");
  const [label, setLabel] = useState("");
  const [note, setNote] = useState("");
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [editing, setEditing] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState("");
  const [draftNote, setDraftNote] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const canEdit = useCan("favorites", "manage");

  const reload = useCallback(() => {
    void listFavorites()
      .then((rows) => {
        setFavorites(rows);
        setError(null);
      })
      .catch((err: unknown) => setError(friendlyError(err, "Could not load favourites")));
  }, []);

  // The Cisco switches of the device inventory; a change on the Devices page shows here straight away.
  useInventory((view) => {
    const options = view.devices
      .filter((device) => device.vendor === "cisco")
      .map((device) => ({ ip: device.ip, name: device.name || device.ip }));
    setSwitches(options);
    setSwitchIp((current) => current || options[0]?.ip || "");
  });

  useEffect(() => {
    reload();
    return onFavoritesChanged(reload);
  }, [reload]);

  async function add(event: React.FormEvent) {
    event.preventDefault();
    setAdding(true);
    setError(null);
    setNotice(null);
    try {
      const known = switches.find((item) => item.ip === switchIp.trim());
      const result = await addFavoritePort({
        data: {
          switchIp: switchIp.trim(),
          switchName: known?.name ?? switchIp.trim(),
          port: port.trim(),
          label,
          note,
        },
      });
      setFavorites(result.favorites);
      setNotice(result.added ? "Saved." : "That port is already in your favourites.");
      if (result.added) {
        setPort("");
        setLabel("");
        setNote("");
        announceFavoritesChanged();
      }
    } catch (err) {
      setError(friendlyError(err, "Could not save the port"));
    } finally {
      setAdding(false);
    }
  }

  function startEdit(row: FavoritePort) {
    setEditing(row.id);
    setRemoving(null);
    setDraftLabel(row.label);
    setDraftNote(row.note);
  }

  async function saveEdit(id: string) {
    setError(null);
    try {
      setFavorites(await updateFavoritePort({ data: { id, label: draftLabel, note: draftNote } }));
      setEditing(null);
      announceFavoritesChanged();
    } catch (err) {
      setError(friendlyError(err, "Could not save the change"));
    }
  }

  async function remove(id: string) {
    setError(null);
    try {
      setFavorites(await removeFavoritePort({ data: { id } }));
      setRemoving(null);
      announceFavoritesChanged();
    } catch (err) {
      setError(friendlyError(err, "Could not delete the port."));
    }
  }

  const groups = useMemo(() => {
    const byswitch = new Map<
      string,
      { switchIp: string; switchName: string; rows: FavoritePort[] }
    >();
    for (const row of favorites ?? []) {
      const group = byswitch.get(row.switchIp) ?? {
        switchIp: row.switchIp,
        switchName: row.switchName,
        rows: [],
      };
      group.rows.push(row);
      byswitch.set(row.switchIp, group);
    }
    return [...byswitch.values()].sort((a, b) => a.switchName.localeCompare(b.switchName));
  }, [favorites]);

  return (
    <div className="flex flex-col gap-5">
      <Panel title="Save a port" className={canEdit ? undefined : "hidden"}>
        <form
          onSubmit={(event) => void add(event)}
          className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,10rem)_minmax(0,1fr)_minmax(0,1.4fr)_auto] md:items-end"
        >
          <Field label="Switch">
            {switches.length > 0 ? (
              <select
                value={switchIp}
                onChange={(event) => setSwitchIp(event.target.value)}
                className={`${fieldClass} h-9 px-2`}
              >
                {switches.map((item) => (
                  <option key={item.ip} value={item.ip}>
                    {item.name === item.ip ? item.ip : `${item.name} (${item.ip})`}
                  </option>
                ))}
              </select>
            ) : (
              <Input
                value={switchIp}
                onChange={(event) => setSwitchIp(event.target.value)}
                placeholder="IP address"
                spellCheck={false}
              />
            )}
          </Field>
          <Field label="Port">
            <Input
              value={port}
              onChange={(event) => setPort(event.target.value)}
              placeholder="Port name"
              title="Like Gi1/0/5"
              spellCheck={false}
              className="font-mono"
            />
          </Field>
          <Field label="Label">
            <Input
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder="Optional"
              maxLength={80}
            />
          </Field>
          <Field label="Note">
            <Input
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Optional"
              maxLength={300}
            />
          </Field>
          <Button type="submit" disabled={adding || !switchIp.trim() || !port.trim()}>
            <Star aria-hidden="true" />
            {adding ? "Saving…" : "Save port"}
          </Button>
        </form>
        {notice ? <p className="mt-3 text-sm text-muted">{notice}</p> : null}
        <p className="mt-3 text-xs text-muted">
          You can also save a port straight from a MAC Lookup result. Favourites are shared with
          everyone who uses PortBee.
        </p>
      </Panel>

      {error ? <p className="text-sm text-down">{error}</p> : null}

      <Panel
        title="Favourite Ports"
        actions={
          favorites && favorites.length > 0 ? (
            <span className="text-xs text-muted">
              {favorites.length} port{favorites.length === 1 ? "" : "s"} on {groups.length} switch
              {groups.length === 1 ? "" : "es"}
            </span>
          ) : null
        }
        bodyClassName="p-0"
      >
        {favorites === null ? (
          <p className="px-4 py-6 text-sm text-muted">Loading…</p>
        ) : favorites.length === 0 ? (
          <Empty title="No favourite ports yet">
            Save ports that have no description so they are easy to find again. Use the form above,
            or the Save port button in MAC Lookup.
          </Empty>
        ) : (
          // One table for every switch, with fixed column widths, so the columns line up down the whole list
          // whatever is in them. Long text is cut off; hovering shows all of it.
          <div className={cn(tableWrap, "rounded-none border-0")}>
            <table className="w-full min-w-[52rem] table-fixed text-left text-sm">
              <colgroup>
                <col className="w-48" />
                <col className="w-[24%]" />
                <col />
                <col className="w-40" />
                <col className="w-36" />
                <col className="w-28" />
              </colgroup>
              <thead className={tableHead}>
                <tr>
                  <th className={th}>Port</th>
                  <th className={th}>Label</th>
                  <th className={th}>Note</th>
                  <th className={th}>MAC when saved</th>
                  <th className={th}>Saved by</th>
                  <th className={`${th} text-right`}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              {groups.map((group) => {
                const open = !folded.has(group.switchIp);
                return (
                  <tbody key={group.switchIp}>
                    <tr className="border-t border-border-strong bg-raised/70">
                      <td colSpan={6} className="px-2 py-1.5">
                        <button
                          type="button"
                          aria-expanded={open}
                          onClick={() =>
                            setFolded((prev) => {
                              const next = new Set(prev);
                              if (open) next.add(group.switchIp);
                              else next.delete(group.switchIp);
                              return next;
                            })
                          }
                          className="flex w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-raised"
                        >
                          <ChevronRight
                            className={cn(
                              "size-4 shrink-0 text-muted transition-transform",
                              open && "rotate-90",
                            )}
                            aria-hidden="true"
                          />
                          <Server className="size-4 shrink-0 text-muted" aria-hidden="true" />
                          <span className="truncate text-sm font-semibold text-fg">
                            {group.switchName}
                          </span>
                          <span className="shrink-0 rounded bg-surface px-1.5 py-0.5 text-[11px] text-muted ring-1 ring-border">
                            IP <span className="font-mono text-fg">{group.switchIp}</span>
                          </span>
                          <span className="ml-auto shrink-0 text-xs text-muted">
                            {group.rows.length} port{group.rows.length === 1 ? "" : "s"}
                          </span>
                        </button>
                      </td>
                    </tr>
                    {open
                      ? group.rows.map((row) => {
                          const isEditing = editing === row.id;
                          return (
                            <tr key={row.id} className={tr}>
                              <td className={td}>
                                <span
                                  className="inline-flex max-w-full items-center gap-1 rounded bg-accent-soft px-1.5 py-0.5 font-mono text-xs font-semibold text-accent"
                                  title={row.port}
                                >
                                  <Cable className="size-3 shrink-0" aria-hidden="true" />
                                  <span className="truncate">{row.port}</span>
                                </span>
                              </td>
                              <td className={td}>
                                {isEditing ? (
                                  <Input
                                    value={draftLabel}
                                    onChange={(event) => setDraftLabel(event.target.value)}
                                    maxLength={80}
                                    aria-label={`Label for ${row.port}`}
                                    className="h-8"
                                  />
                                ) : (
                                  <span
                                    className="block truncate font-medium text-fg"
                                    title={row.label || undefined}
                                  >
                                    {row.label || <span className="font-normal text-faint">—</span>}
                                  </span>
                                )}
                              </td>
                              <td className={td}>
                                {isEditing ? (
                                  <Input
                                    value={draftNote}
                                    onChange={(event) => setDraftNote(event.target.value)}
                                    maxLength={300}
                                    aria-label={`Note for ${row.port}`}
                                    className="h-8"
                                  />
                                ) : (
                                  <span
                                    className="block truncate text-muted"
                                    title={row.note || undefined}
                                  >
                                    {row.note || <span className="text-faint">—</span>}
                                  </span>
                                )}
                              </td>
                              <td className={td}>
                                <span
                                  className="block truncate font-mono text-xs text-muted"
                                  title={row.mac || undefined}
                                >
                                  {row.mac || "—"}
                                </span>
                              </td>
                              <td className={td}>
                                <span
                                  className="block truncate text-xs text-muted"
                                  title={`${row.addedBy}${shortDate(row.addedAt) ? ` · ${shortDate(row.addedAt)}` : ""}`}
                                >
                                  {row.addedBy || "—"}
                                  {shortDate(row.addedAt) ? ` · ${shortDate(row.addedAt)}` : ""}
                                </span>
                              </td>
                              <td className={`${td} text-right`}>
                                {isEditing ? (
                                  <span className="inline-flex gap-1">
                                    <Button
                                      type="button"
                                      size="sm"
                                      className="w-8 px-0"
                                      onClick={() => void saveEdit(row.id)}
                                      aria-label="Save"
                                      title="Save"
                                    >
                                      <Check aria-hidden="true" />
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      className="w-8 px-0"
                                      onClick={() => setEditing(null)}
                                      aria-label="Cancel"
                                      title="Cancel"
                                    >
                                      <X aria-hidden="true" />
                                    </Button>
                                  </span>
                                ) : removing === row.id ? (
                                  <span className="inline-flex flex-wrap items-center justify-end gap-1.5 text-xs">
                                    <span className="text-fg">Delete {row.port}?</span>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="destructive"
                                      onClick={() => void remove(row.id)}
                                    >
                                      Delete
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      onClick={() => setRemoving(null)}
                                    >
                                      Keep
                                    </Button>
                                  </span>
                                ) : !canEdit ? null : (
                                  <span className="inline-flex gap-1">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      className="w-8 px-0"
                                      onClick={() => startEdit(row)}
                                      aria-label={`Edit ${row.port}`}
                                      title="Edit"
                                    >
                                      <Pencil aria-hidden="true" />
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      className="w-8 px-0"
                                      onClick={() => {
                                        setRemoving(row.id);
                                        setEditing(null);
                                      }}
                                      aria-label={`Delete ${row.port}`}
                                      title="Delete"
                                    >
                                      <Trash2 aria-hidden="true" />
                                    </Button>
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      : null}
                  </tbody>
                );
              })}
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
