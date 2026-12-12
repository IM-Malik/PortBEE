import { useNavText } from "@/lib/nav/context";
import { Copy, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { LockedNote } from "@/components/locked-note";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { FEATURES } from "@/lib/edition";
import { deleteRole, getRoles, saveRole, type RolesView } from "@/lib/users/functions";
import {
  ADMIN_PERMISSIONS,
  AREA_GROUPS,
  AREAS,
  LEVEL_NAMES,
  LEVELS,
  VIEWER_PERMISSIONS,
  everywhere,
  fit,
  type Area,
  type Level,
  type Permissions,
} from "@/lib/users/permissions";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";

type Draft = {
  id: string | null;
  name: string;
  description: string;
  permissions: Permissions;
};
type Selected =
  { kind: "builtin"; id: "admin" | "viewer" } | { kind: "custom"; id: string } | { kind: "new" };

const keyOf = (selection: Selected): string => (selection.kind === "new" ? "new" : selection.id);

/** What is open when the address names no role. */
const firstSelection = (view: RolesView): Selected =>
  view.roles[0] ? { kind: "custom", id: view.roles[0].id } : { kind: "builtin", id: "admin" };

/** The role an address names: a built-in one, a new one, or a custom role that still exists. */
function selectionFrom(key: string | undefined, view: RolesView): Selected | null {
  if (key === "admin" || key === "viewer") return { kind: "builtin", id: key };
  if (key === "new") return { kind: "new" };
  return key && view.roles.some((role) => role.id === key) ? { kind: "custom", id: key } : null;
}

const rank = (level: Level) => LEVELS.indexOf(level);
const message = (err: unknown) => friendlyError(err);

const LEVEL_TONE: Record<Level, string> = {
  none: "text-faint",
  view: "text-fg",
  use: "text-accent",
  manage: "text-up",
};

/**
 * Settings → Roles. Admin and Read-only are built in. Custom roles set each tab and each admin part
 * of Settings to No access, View, Use or Admin, with a slider per area.
 */
export function RolesPanel() {
  const [view, setView] = useState<RolesView | null>(null);
  const [selected, setSelected] = useState<Selected>({ kind: "builtin", id: "admin" });
  // The role open is in the address (?settings=roles&role=helpdesk; admin, viewer, new, or a custom role's id).
  const [roleParam, setRoleParam] = useNavText("settings:roles", "role");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<"save" | "delete" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    void getRoles()
      .then((next) => {
        setView(next);
        const asked = selectionFrom(roleParam, next);
        if (asked) open(asked, next, true);
        else if (next.roles[0]) {
          open({ kind: "custom", id: next.roles[0].id }, next, true);
          setRoleParam(next.roles[0].id, true);
        }
      })
      .catch((err: unknown) => setNote({ ok: false, text: message(err) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Back, Forward or a link named another role: open it (what is in the address and what is open then match).
  useEffect(() => {
    if (!view) return;
    // An address with no role shows the first custom role, or Admin when there are none.
    const asked = roleParam === undefined ? firstSelection(view) : selectionFrom(roleParam, view);
    if (asked && keyOf(asked) !== keyOf(selected)) open(asked, view, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the address or the roles change
  }, [roleParam, view]);

  /** `fromAddress`: the address already says it, so it isn't written again. */
  function open(next: Selected, from: RolesView | null = view, fromAddress = false) {
    if (!fromAddress) setRoleParam(keyOf(next));
    setSelected(next);
    setNote(null);
    setConfirmDelete(false);
    if (next.kind === "custom") {
      const role = from?.roles.find((item) => item.id === next.id);
      setDraft(
        role
          ? {
              id: role.id,
              name: role.name,
              description: role.description,
              permissions: role.permissions,
            }
          : null,
      );
    } else if (next.kind === "new") {
      setDraft({
        id: null,
        name: "",
        description: "",
        permissions: everywhere("none"),
      });
    } else setDraft(null);
  }

  function copyOf(name: string, permissions: Permissions) {
    setRoleParam("new");
    setSelected({ kind: "new" });
    setNote(null);
    setDraft({
      id: null,
      name: `${name} (copy)`.slice(0, 40),
      description: "",
      permissions: clampTo(permissions),
    });
  }

  /** Never more than the editor has: the server refuses that anyway. */
  function clampTo(permissions: Permissions): Permissions {
    if (!view) return permissions;
    return Object.fromEntries(
      AREAS.map((area) => [
        area.id,
        rank(permissions[area.id]) > rank(view.mine[area.id])
          ? fit(area.id, view.mine[area.id])
          : permissions[area.id],
      ]),
    ) as Permissions;
  }

  async function save() {
    if (!draft) return;
    setBusy("save");
    setNote(null);
    try {
      const next = await saveRole({
        data: {
          id: draft.id,
          name: draft.name,
          description: draft.description,
          permissions: draft.permissions,
        },
      });
      setView(next);
      open({ kind: "custom", id: next.savedId }, next);
      setNote({
        ok: true,
        text: draft.id
          ? "Saved. People with this role get the change at once."
          : "Role made. Give it to users in Settings → Users, or to directory and SSO groups in Settings → Sign-in → Groups and roles.",
      });
    } catch (err) {
      setNote({ ok: false, text: message(err) });
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!draft?.id) return;
    setBusy("delete");
    setNote(null);
    try {
      const next = await deleteRole({ data: { id: draft.id } });
      setView(next);
      open({ kind: "builtin", id: "admin" }, next);
      setNote({ ok: true, text: "Role deleted." });
    } catch (err) {
      setNote({ ok: false, text: message(err) });
    } finally {
      setBusy(null);
      setConfirmDelete(false);
    }
  }

  if (!view) return note ? <p className="text-sm text-down">{note.text}</p> : null;

  const editable = view.canManage && view.rolesOn && draft !== null;
  const shown: Permissions =
    draft?.permissions ??
    (selected.kind === "builtin" && selected.id === "viewer"
      ? VIEWER_PERMISSIONS
      : ADMIN_PERMISSIONS);
  const shownName = draft
    ? draft.name || "New role"
    : selected.kind === "builtin" && selected.id === "viewer"
      ? "Read-only"
      : "Admin";
  const usedBy = draft?.id
    ? (view.usedBy[draft.id] ?? 0)
    : selected.kind === "builtin"
      ? (view.usedBy[selected.id] ?? 0) + (selected.id === "admin" ? (view.usedBy.owner ?? 0) : 0)
      : 0;
  const setLevel = (area: Area, level: Level) =>
    draft && setDraft({ ...draft, permissions: { ...draft.permissions, [area.id]: level } });
  const setAll = (level: Level) =>
    draft && setDraft({ ...draft, permissions: clampTo(everywhere(level)) });

  return (
    <div className="flex flex-col gap-5">
      {!view.rolesOn ? (
        <LockedNote feature={FEATURES.roles}>
          Create roles that open only the tools someone needs, at the level they need: for example a
          role that only sees Certs &amp; Licenses, and is admin there.
        </LockedNote>
      ) : null}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[15rem_minmax(0,1fr)]">
        <nav
          aria-label="Roles"
          className="pn-panel flex flex-col gap-1 rounded-lg border border-border bg-surface p-2 shadow-panel"
        >
          <p className="px-2 pb-1 pt-1 text-xs font-medium text-muted">Built in</p>
          {(["admin", "viewer"] as const).map((id) => (
            <RoleLink
              key={id}
              active={selected.kind === "builtin" && selected.id === id}
              onClick={() => open({ kind: "builtin", id })}
              name={id === "admin" ? "Admin" : "Read-only"}
              count={(view.usedBy[id] ?? 0) + (id === "admin" ? (view.usedBy.owner ?? 0) : 0)}
            />
          ))}
          <p className="px-2 pb-1 pt-3 text-xs font-medium text-muted">Custom</p>
          {view.roles.map((role) => (
            <RoleLink
              key={role.id}
              active={selected.kind === "custom" && selected.id === role.id}
              onClick={() => open({ kind: "custom", id: role.id })}
              name={role.name}
              count={view.usedBy[role.id] ?? 0}
            />
          ))}
          {view.roles.length === 0 ? (
            <p className="px-2 py-1 text-xs text-faint">None yet.</p>
          ) : null}
          {view.canManage && view.rolesOn ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="mt-2"
              onClick={() => open({ kind: "new" })}
            >
              <Plus aria-hidden="true" />
              New role
            </Button>
          ) : null}
        </nav>

        <Panel
          title={shownName}
          actions={
            view.canManage && view.rolesOn ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => copyOf(shownName, shown)}
              >
                <Copy aria-hidden="true" />
                Copy as new role
              </Button>
            ) : null
          }
        >
          <form
            className="flex flex-col gap-5"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            {draft === null ? (
              <p className="flex items-start gap-2 rounded-md border border-border bg-raised px-3 py-2 text-xs leading-relaxed text-muted">
                <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                {selected.kind === "builtin" && selected.id === "viewer"
                  ? "Built in, can't be changed: looks at everything, runs the tools and presses buttons, but changes nothing that's saved."
                  : "Built in, can't be changed: everything. The owner is always an admin."}{" "}
                {usedBy
                  ? `${usedBy} ${usedBy === 1 ? "user has" : "users have"} it.`
                  : "Nobody has it."}{" "}
                Use “Copy as new role” to start a custom role from it.
              </p>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Name">
                  <Input
                    value={draft.name}
                    onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                    maxLength={40}
                    disabled={!editable}
                    placeholder="Licensing team"
                  />
                </Field>
                <Field label="Description (optional)">
                  <Input
                    value={draft.description}
                    onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                    maxLength={200}
                    disabled={!editable}
                  />
                </Field>
              </div>
            )}

            {editable ? (
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                <span>Set every area to</span>
                {LEVELS.map((level) => (
                  <Button
                    key={level}
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setAll(level)}
                  >
                    {LEVEL_NAMES[level]}
                  </Button>
                ))}
                <span className="text-faint">(the nearest level each area has)</span>
              </div>
            ) : null}

            <p className="text-xs text-muted">
              A level in <span className="italic text-faint">grey italics</span> is inapplicable:
              that area has no such level (Ping, for example, has nothing to view without running
              it).
            </p>
            <div className="flex flex-col gap-5">
              {AREA_GROUPS.map((group) => (
                <section key={group} className="flex flex-col">
                  <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">
                    {group}
                  </h3>
                  <div className="divide-y divide-border rounded-md border border-border">
                    {AREAS.filter((area) => area.group === group).map((area, index) => (
                      <AreaRow
                        key={area.id}
                        area={area}
                        level={shown[area.id]}
                        max={view.mine[area.id]}
                        disabled={!editable}
                        striped={index % 2 === 1}
                        onChange={(level) => setLevel(area, level)}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </div>

            {draft ? (
              <p className="text-xs leading-relaxed text-muted">
                To give this role to directory or SSO groups, use Settings → Sign-in → Groups and
                roles.
              </p>
            ) : null}

            {editable ? (
              <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
                <Button type="submit" disabled={busy !== null}>
                  {busy === "save" ? "Saving…" : draft.id ? "Save role" : "Create role"}
                </Button>
                {draft.id ? (
                  confirmDelete ? (
                    <>
                      <span className="text-sm text-fg">Delete the role {draft.name}?</span>
                      <Button
                        type="button"
                        variant="destructive"
                        disabled={busy !== null}
                        onClick={() => void remove()}
                      >
                        <Trash2 aria-hidden="true" />
                        {busy === "delete" ? "Deleting…" : "Delete"}
                      </Button>
                      <Button type="button" variant="ghost" onClick={() => setConfirmDelete(false)}>
                        Keep
                      </Button>
                    </>
                  ) : (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => setConfirmDelete(true)}
                      title={usedBy ? "Give its users another role first." : undefined}
                    >
                      <Trash2 aria-hidden="true" />
                      Delete role
                    </Button>
                  )
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => open({ kind: "builtin", id: "admin" })}
                  >
                    Cancel
                  </Button>
                )}
                {draft.id ? (
                  <span className="text-xs text-muted">
                    {usedBy
                      ? `${usedBy} ${usedBy === 1 ? "user has" : "users have"} this role.`
                      : "Nobody has this role yet."}
                  </span>
                ) : null}
              </div>
            ) : null}
            {note ? (
              <p className={cn("text-sm", note.ok ? "text-up" : "text-down")} role="status">
                {note.text}
              </p>
            ) : null}
          </form>
        </Panel>
      </div>
    </div>
  );
}

function RoleLink({
  name,
  count,
  active,
  onClick,
}: {
  name: string;
  count: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "true" : undefined}
      className={cn(
        "flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors",
        active ? "bg-accent-soft font-medium text-fg" : "text-muted hover:bg-raised hover:text-fg",
      )}
    >
      <span className="truncate">{name}</span>
      <span
        className="shrink-0 text-xs text-faint"
        title={`${count} ${count === 1 ? "user" : "users"}`}
      >
        {count}
      </span>
    </button>
  );
}

/**
 * One area: a slider with four stops. Stops the area doesn't have (a ping has no "View"), or that
 * go beyond the editor's own access, are skipped.
 */
function AreaRow({
  area,
  level,
  max,
  disabled,
  striped,
  onChange,
}: {
  area: Area;
  level: Level;
  max: Level;
  disabled: boolean;
  striped: boolean;
  onChange: (level: Level) => void;
}) {
  const allowed = area.levels.filter((item) => rank(item) <= rank(max));
  const pick = (value: number) => {
    // Snap to the nearest stop this area has; on a tie, go the way the slider moved.
    const up = value > rank(level);
    const best = [...allowed].sort(
      (a, b) =>
        Math.abs(rank(a) - value) - Math.abs(rank(b) - value) ||
        (up ? rank(b) - rank(a) : rank(a) - rank(b)),
    )[0];
    if (best && best !== level) onChange(best);
  };
  const help = area.help[level] ?? "";
  const id = `level-${area.id}`;
  return (
    <div
      className={cn(
        "grid gap-x-6 gap-y-1 px-3 py-2.5 md:grid-cols-[11rem_minmax(0,22rem)_minmax(0,1fr)] md:items-center",
        striped ? "bg-surface" : "bg-raised",
      )}
    >
      <label htmlFor={id} className="text-sm font-medium text-fg">
        {area.label}
      </label>
      <div className="flex flex-col gap-0.5">
        <input
          id={id}
          type="range"
          min={0}
          max={3}
          step={1}
          value={rank(level)}
          disabled={disabled}
          onChange={(event) => pick(Number(event.target.value))}
          aria-valuetext={LEVEL_NAMES[level]}
          className="w-full accent-[var(--color-accent)] disabled:opacity-60"
        />
        <div className="grid grid-cols-4 text-[11px]">
          {LEVELS.map((item, index) => {
            const has = area.levels.includes(item);
            const reachable = allowed.includes(item);
            return (
              <button
                key={item}
                type="button"
                tabIndex={-1}
                disabled={disabled || !reachable}
                onClick={() => onChange(item)}
                title={
                  !has
                    ? `Inapplicable: ${area.label} has no “${LEVEL_NAMES[item]}” level.`
                    : !reachable
                      ? "Beyond your own access"
                      : undefined
                }
                aria-label={!has ? `${LEVEL_NAMES[item]} (inapplicable)` : undefined}
                className={cn(
                  index === 0 ? "text-left" : index === 3 ? "text-right" : "text-center",
                  !has
                    ? "cursor-default italic text-faint/60"
                    : item === level
                      ? cn("font-semibold", LEVEL_TONE[item])
                      : "text-muted",
                  has && reachable && !disabled && "hover:text-fg",
                )}
              >
                {LEVEL_NAMES[item]}
              </button>
            );
          })}
        </div>
      </div>
      <p className={cn("text-xs leading-relaxed", level === "none" ? "text-faint" : "text-muted")}>
        {help}
      </p>
    </div>
  );
}
