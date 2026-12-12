import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderPlus,
  GripVertical,
  KeyRound,
  Lock,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Server,
  ShieldAlert,
  Tags,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { DeviceForm, GroupForm } from "@/components/devices/forms";
import { KindsPanel } from "@/components/devices/kinds-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Panel } from "@/components/ui/panel";
import { Textarea } from "@/components/ui/textarea";
import {
  changeInventory,
  getHostKeys,
  trustDeviceKey,
  type DeviceHostKey,
  type InventoryChange,
} from "@/lib/devices/functions";
import { lockedIpsOf } from "@/lib/devices/picker";
import {
  buildTree,
  devicesUnder,
  diffInventory,
  fromText,
  groupPath,
  toText,
  type TreeNode,
} from "@/lib/devices/tree";
import type { Device, DeviceGroup, Inventory } from "@/lib/devices/types";
import { announceDevicesChanged, useInventory } from "@/lib/devices/use-inventory";
import { refreshLicense } from "@/lib/license/use-license";
import { useFoldedGroups } from "@/lib/switches/use-folded-groups";
import { useCan } from "@/lib/users/me";
import { allTypes, BUILTIN_VENDORS, typeName, vendorName } from "@/lib/devices/kinds";
import { formatDate } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { LoginsPanel } from "@/components/devices/logins-panel";
import { useDeviceLogins } from "@/lib/devices/use-logins";
import { friendlyError } from "@/lib/errors";

const menuItem =
  "flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-sm text-fg outline-none data-[highlighted]:bg-raised";

type Form =
  | { kind: "device"; editing: Device | null; groupId: string | null }
  | { kind: "group"; editing: DeviceGroup | null; parentId: string | null }
  | { kind: "text" }
  | { kind: "kinds" };

/** What is being dragged: a device (by IP) or a group (by id). */
type Dragged = { type: "device"; ip: string } | { type: "group"; id: string };

/**
 * Inventory → Devices: the one place where devices and their groups are added, changed, moved and
 * deleted. Every tool picks from this list.
 */
export function DevicesPanel() {
  const canEdit = useCan("devices", "manage");
  const inventory = useInventory();
  const view = inventory.view;
  // Which login each device uses (for the person looking), shown on its row.
  const { view: loginView } = useDeviceLogins();
  const folds = useFoldedGroups("devices-page");
  const [form, setForm] = useState<Form | null>(null);
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ label: string; change: InventoryChange } | null>(null);
  // What is being dragged. Kept in a ref too: a drop can arrive before the page re-renders.
  const [dragged, setDragged] = useState<Dragged | null>(null);
  const draggedRef = useRef<Dragged | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  // Each device's remembered SSH key; a device whose key changed is refused until an admin trusts it.
  const [hostKeys, setHostKeys] = useState<Record<string, DeviceHostKey>>({});
  const [trusting, setTrusting] = useState<Device | null>(null);
  useEffect(() => {
    void getHostKeys()
      .then(setHostKeys)
      .catch(() => undefined);
  }, [view]);

  async function trust(device: Device) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setHostKeys(await trustDeviceKey({ data: { ip: device.ip } }));
      setNotice(
        `${device.name || device.ip}: the new SSH key is trusted. Tools connect to it again.`,
      );
      setTrusting(null);
    } catch (err) {
      setError(friendlyError(err, "Could not trust the new key."));
    } finally {
      setBusy(false);
    }
  }

  const tree = useMemo(() => (view ? buildTree(view) : null), [view]);
  const locked = useMemo(() => (view ? lockedIpsOf(view) : new Set<string>()), [view]);

  /** Saves a change and keeps the open form open (types and vendors); returns the problem, or null. */
  async function applyInPlace(change: InventoryChange): Promise<string | null> {
    setBusy(true);
    try {
      const next = await changeInventory({ data: change });
      inventory.adopt(next);
      announceDevicesChanged(next);
      return null;
    } catch (err) {
      return friendlyError(err, "Could not save the change. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function apply(change: InventoryChange, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await changeInventory({ data: change });
      inventory.adopt(next);
      announceDevicesChanged(next);
      void refreshLicense().catch(() => undefined);
      setNotice(done);
      setForm(null);
      setConfirm(null);
    } catch (err) {
      setError(friendlyError(err, "Could not save the change to the devices. Try again."));
    } finally {
      setBusy(false);
    }
  }

  if (!view || !tree) {
    return <p className="text-sm text-muted">{inventory.error ?? "Loading the device list…"}</p>;
  }

  const full = view.limit !== null && view.devices.length >= view.limit;
  const q = query.trim().toLowerCase();
  const matches = (device: Device) =>
    !q ||
    device.name.toLowerCase().includes(q) ||
    device.ip.toLowerCase().includes(q) ||
    typeName(view, device.type).toLowerCase().includes(q) ||
    vendorName(view, device).toLowerCase().includes(q);
  const groupMatches = (node: TreeNode): boolean =>
    !q ||
    node.group.name.toLowerCase().includes(q) ||
    devicesUnder(node).some(matches) ||
    node.children.some(groupMatches);

  // ---- Drag and drop: a device or a group onto a group, or onto "Top level". ----
  const dropProps = (groupId: string | null) => {
    const key = groupId ?? "(top)";
    return canEdit
      ? {
          onDragOver: (event: DragEvent) => {
            if (!draggedRef.current) return;
            event.preventDefault();
            setDropTarget(key);
          },
          onDragLeave: () => setDropTarget((current) => (current === key ? null : current)),
          onDrop: (event: DragEvent) => {
            const item = draggedRef.current;
            if (!item) return;
            event.preventDefault();
            setDropTarget(null);
            draggedRef.current = null;
            setDragged(null);
            if (item.type === "device") {
              const device = view.devices.find((row) => row.ip === item.ip);
              if (device && device.groupId !== groupId)
                void apply(
                  { action: "move-devices", ips: [item.ip], groupId },
                  `${device.name || device.ip} moved.`,
                );
            } else if (item.id !== groupId) {
              const group = view.groups.find((row) => row.id === item.id);
              if (group && group.parentId !== groupId)
                void apply(
                  { action: "move-group", id: item.id, parentId: groupId },
                  `Group "${group.name}" moved.`,
                );
            }
          },
        }
      : {};
  };
  const dragProps = (item: Dragged) =>
    canEdit
      ? {
          draggable: true,
          onDragStart: (event: DragEvent) => {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", item.type === "device" ? item.ip : item.id);
            draggedRef.current = item;
            setDragged(item);
          },
          onDragEnd: () => {
            draggedRef.current = null;
            setDragged(null);
            setDropTarget(null);
          },
        }
      : {};

  const deviceRow = (device: Device, depth: number) => {
    if (!matches(device)) return null;
    return (
      <div
        key={device.ip}
        {...dragProps({ type: "device", ip: device.ip })}
        className={cn(
          "group/row flex items-center gap-2 rounded-md py-1.5 pr-1 hover:bg-raised",
          locked.has(device.ip) && "opacity-70",
        )}
        style={{ paddingLeft: `${0.5 + depth * 1.5}rem` }}
      >
        {canEdit ? (
          <GripVertical
            className="size-3.5 shrink-0 cursor-grab text-faint opacity-0 group-hover/row:opacity-100"
            aria-hidden="true"
          />
        ) : null}
        <Server className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
        {locked.has(device.ip) ? (
          <Lock
            className="size-3 shrink-0 text-down"
            aria-label={`Over the ${view.limitName} limit`}
          />
        ) : null}
        <span
          className="min-w-0 truncate text-sm font-medium text-fg"
          title={
            hostKeys[device.ip]
              ? `SSH key ${hostKeys[device.ip].fingerprint}, remembered ${formatDate(hostKeys[device.ip].firstSeen)}`
              : undefined
          }
        >
          {device.name || device.ip}
        </span>
        {device.name ? (
          <span className="shrink-0 font-mono text-xs text-muted">{device.ip}</span>
        ) : null}
        {hostKeys[device.ip]?.changed ? (
          <span className="flex shrink-0 items-center gap-1.5">
            <Badge
              className="gap-1 bg-down/10 text-down"
              title="Every tool refuses to connect to it until an admin trusts the new key."
            >
              <ShieldAlert className="size-3" aria-hidden="true" />
              SSH key changed
            </Badge>
            {canEdit ? (
              <button
                type="button"
                onClick={() => setTrusting(device)}
                className="text-xs font-medium text-accent hover:underline"
              >
                Trust the new key
              </button>
            ) : null}
          </span>
        ) : null}
        {loginView ? (
          loginView.coverage[device.ip] ? (
            <span
              className="ml-auto hidden shrink-0 items-center gap-1 text-xs text-muted sm:flex"
              title={`Signs in as ${loginView.coverage[device.ip]!.username}`}
            >
              <KeyRound className="size-3" aria-hidden="true" />
              {loginView.coverage[device.ip]!.name}
            </span>
          ) : (
            <span className="ml-auto hidden shrink-0 items-center gap-1 text-xs text-idle sm:flex">
              <KeyRound className="size-3" aria-hidden="true" />
              No login
            </span>
          )
        ) : null}
        <span className={cn("flex shrink-0 items-center gap-1.5", !loginView && "ml-auto")}>
          {vendorName(view, device) ? (
            <span className="hidden text-xs text-muted sm:inline">{vendorName(view, device)}</span>
          ) : null}
          <Badge>{typeName(view, device.type)}</Badge>
        </span>
        {canEdit ? (
          <RowMenu label={`Actions for ${device.name || device.ip}`}>
            <DropdownMenu.Item
              className={menuItem}
              onSelect={() => setForm({ kind: "device", editing: device, groupId: device.groupId })}
            >
              <Pencil className="size-4 text-muted" aria-hidden="true" />
              Edit or move
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={cn(menuItem, "text-down")}
              onSelect={() =>
                setConfirm({
                  label: `Delete ${device.name || device.ip} (${device.ip})?`,
                  change: { action: "delete-devices", ips: [device.ip] },
                })
              }
            >
              <Trash2 className="size-4" aria-hidden="true" />
              Delete
            </DropdownMenu.Item>
          </RowMenu>
        ) : null}
      </div>
    );
  };

  const groupRow = (node: TreeNode): React.ReactNode => {
    if (!groupMatches(node)) return null;
    // While searching, every group with a match is shown open.
    const open = q ? true : folds.isOpen(node.group.id);
    const total = devicesUnder(node).length;
    const target = dropTarget === node.group.id;
    return (
      <div key={node.group.id}>
        <div
          {...dragProps({ type: "group", id: node.group.id })}
          {...dropProps(node.group.id)}
          className={cn(
            "group/row flex items-center gap-2 rounded-md py-1.5 pr-1",
            target ? "bg-accent-soft ring-1 ring-accent" : "hover:bg-raised",
          )}
          style={{ paddingLeft: `${0.5 + node.depth * 1.5}rem` }}
        >
          {canEdit ? (
            <GripVertical
              className="size-3.5 shrink-0 cursor-grab text-faint opacity-0 group-hover/row:opacity-100"
              aria-hidden="true"
            />
          ) : null}
          <button
            type="button"
            onClick={() => folds.setOpen(node.group.id, !open)}
            aria-expanded={open}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          >
            {open ? (
              <ChevronDown className="size-4 shrink-0 text-muted" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden="true" />
            )}
            <Folder className="size-4 shrink-0 text-accent" aria-hidden="true" />
            <span className="truncate text-sm font-semibold text-fg">{node.group.name}</span>
            <span className="shrink-0 text-xs tabular-nums text-muted">{total}</span>
          </button>
          {canEdit ? (
            <RowMenu label={`Actions for group ${node.group.name}`}>
              <DropdownMenu.Item
                className={menuItem}
                disabled={full}
                onSelect={() => setForm({ kind: "device", editing: null, groupId: node.group.id })}
              >
                <Plus className="size-4 text-muted" aria-hidden="true" />
                Add a device here
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className={menuItem}
                onSelect={() => setForm({ kind: "group", editing: null, parentId: node.group.id })}
              >
                <FolderPlus className="size-4 text-muted" aria-hidden="true" />
                Add a group inside
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className={menuItem}
                onSelect={() =>
                  setForm({ kind: "group", editing: node.group, parentId: node.group.parentId })
                }
              >
                <Pencil className="size-4 text-muted" aria-hidden="true" />
                Rename or move
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className={cn(menuItem, "text-down")}
                onSelect={() =>
                  setConfirm({
                    label: `Delete the group "${node.group.name}"? Its ${total === 1 ? "device" : `${total} devices`} and subgroups move up one level; nothing else is deleted.`,
                    change: { action: "delete-group", id: node.group.id },
                  })
                }
              >
                <Trash2 className="size-4" aria-hidden="true" />
                Delete group
              </DropdownMenu.Item>
            </RowMenu>
          ) : null}
        </div>
        {open ? (
          <>
            {node.devices.map((device) => deviceRow(device, node.depth + 1))}
            {node.children.map(groupRow)}
          </>
        ) : null}
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1 sm:max-w-xs">
          <Search
            className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-faint"
            aria-hidden="true"
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search devices and groups"
            className="pl-8"
            aria-label="Search"
          />
        </div>
        <span className="text-sm text-muted">
          {view.limit === null
            ? `${view.devices.length} devices`
            : `${view.devices.length} of ${view.limit} devices`}{" "}
          · {view.groups.length} {view.groups.length === 1 ? "group" : "groups"}
        </span>
        {canEdit ? (
          <div className="ml-auto flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={full}
              title={full ? `The ${view.limitName} allows up to ${view.limit} devices.` : undefined}
              onClick={() => setForm({ kind: "device", editing: null, groupId: null })}
            >
              <Plus aria-hidden="true" />
              Device
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setForm({ kind: "group", editing: null, parentId: null })}
            >
              <FolderPlus aria-hidden="true" />
              Group
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setText(toText(view));
                setForm({ kind: "text" });
              }}
            >
              <FileText aria-hidden="true" />
              Edit as text
            </Button>
            <Button type="button" variant="secondary" onClick={() => setForm({ kind: "kinds" })}>
              <Tags aria-hidden="true" />
              Types and vendors
            </Button>
          </div>
        ) : null}
      </div>

      {error ? (
        <p className="rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="rounded-md border border-up/30 bg-up/10 px-3 py-2 text-sm text-up">
          {notice}
        </p>
      ) : null}
      {locked.size ? (
        <p className="rounded-md border border-down/30 bg-down/10 px-3 py-2 text-xs leading-relaxed text-down">
          {locked.size} {locked.size === 1 ? "device is" : "devices are"} over the {view.limitName}{" "}
          limit of {view.limit}, so the tools do not use {locked.size === 1 ? "it" : "them"}.
          Nothing was deleted. Renew or upgrade the license in Settings → License, or delete other
          devices.
        </p>
      ) : null}

      {trusting && hostKeys[trusting.ip]?.changed ? (
        <Panel className="border-down/40">
          <div className="flex flex-col gap-2 text-sm">
            <p className="text-fg">
              Trust the new SSH key of{" "}
              <span className="font-semibold">{trusting.name || trusting.ip}</span> ({trusting.ip})?
            </p>
            <p className="font-mono text-xs text-muted">
              Was {hostKeys[trusting.ip].fingerprint}
              <br />
              Now {hostKeys[trusting.ip].changed!.fingerprint}
            </p>
            <p className="text-xs leading-relaxed text-muted">
              Only if the device was replaced, reset or had its firmware reinstalled. If you don't
              know why its key changed, something else may be answering at its address: check before
              trusting it. On the device, <span className="font-mono">show ip ssh</span> or{" "}
              <span className="font-mono">show crypto key mypubkey</span> shows its key.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" disabled={busy} onClick={() => void trust(trusting)}>
                Trust the new key
              </Button>
              <Button type="button" variant="secondary" size="sm" onClick={() => setTrusting(null)}>
                Keep refusing it
              </Button>
            </div>
          </div>
        </Panel>
      ) : null}

      {confirm ? (
        <Panel className="border-down/40">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="min-w-48 flex-1 text-fg">{confirm.label}</span>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={() => void apply(confirm.change, "Deleted.")}
            >
              Delete
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={() => setConfirm(null)}>
              Keep
            </Button>
          </div>
        </Panel>
      ) : null}

      {form?.kind === "device" ? (
        <DeviceForm
          key={form.editing?.ip ?? `new-${form.groupId}`}
          inventory={view}
          editing={form.editing}
          groupId={form.groupId}
          busy={busy}
          onCancel={() => setForm(null)}
          onAddKind={(kind, name) => applyInPlace({ action: "add-kind", kind, name })}
          onSave={(device) =>
            void apply(
              form.editing
                ? {
                    action: "edit-device",
                    ip: form.editing.ip,
                    name: device.name,
                    newIp: device.ip.trim(),
                    type: device.type,
                    vendor: device.vendor,
                    groupId: device.groupId,
                  }
                : {
                    action: "add-device",
                    name: device.name,
                    ip: device.ip.trim(),
                    type: device.type,
                    vendor: device.vendor,
                    groupId: device.groupId,
                  },
              form.editing ? "Device saved." : `${device.name || device.ip} added.`,
            )
          }
        />
      ) : form?.kind === "kinds" ? (
        <KindsPanel
          inventory={view}
          busy={busy}
          onChange={applyInPlace}
          onClose={() => setForm(null)}
        />
      ) : form?.kind === "group" ? (
        <GroupForm
          key={form.editing?.id ?? `new-${form.parentId}`}
          inventory={view}
          editing={form.editing}
          parentId={form.parentId}
          busy={busy}
          onCancel={() => setForm(null)}
          onSave={(name, parentId) => {
            const editing = form.editing;
            if (!editing) {
              void apply({ action: "add-group", name, parentId }, `Group "${name.trim()}" added.`);
            } else if (name.trim() !== editing.name) {
              void apply({ action: "rename-group", id: editing.id, name }, `Group renamed.`).then(
                () => {
                  if (parentId !== editing.parentId)
                    void apply({ action: "move-group", id: editing.id, parentId }, "Group saved.");
                },
              );
            } else if (parentId !== editing.parentId) {
              void apply({ action: "move-group", id: editing.id, parentId }, "Group moved.");
            } else {
              setForm(null);
            }
          }}
        />
      ) : form?.kind === "text" ? (
        <TextEditor
          inventory={view}
          text={text}
          busy={busy}
          onChange={setText}
          onCancel={() => setForm(null)}
          onSave={() => void apply({ action: "save-text", text }, "The list was saved.")}
        />
      ) : null}

      <Panel bodyClassName="p-2">
        {view.devices.length === 0 && view.groups.length === 0 ? (
          <Empty title="No devices yet">
            {canEdit
              ? "Add devices here once, and every tool (MAC Lookup, Port Inspector, Config Backups, Buttons) picks from this list. Put them in groups, and groups inside groups, however you like."
              : "An admin adds devices here. Every tool picks from this list."}
          </Empty>
        ) : (
          <div className="flex flex-col">
            {canEdit && dragged ? (
              <div
                {...dropProps(null)}
                className={cn(
                  "mb-1 rounded-md border border-dashed px-3 py-2 text-center text-xs",
                  dropTarget === "(top)"
                    ? "border-accent bg-accent-soft text-accent"
                    : "border-border-strong text-muted",
                )}
              >
                Drop here for the top level (no group)
              </div>
            ) : null}
            {tree.devices.map((device) => deviceRow(device, 0))}
            {tree.groups.map(groupRow)}
            {q && !view.devices.some(matches) && !tree.groups.some(groupMatches) ? (
              <p className="px-3 py-4 text-center text-sm text-muted">Nothing matches "{query}".</p>
            ) : null}
          </div>
        )}
      </Panel>
      {canEdit && view.devices.length > 0 ? (
        <p className="text-xs text-muted">
          Drag a device or a group onto another group to move it, or use its ⋯ menu.
        </p>
      ) : null}

      {view.devices.length > 0 ? <LoginsPanel inventory={view} canManageShared={canEdit} /> : null}
    </div>
  );
}

function RowMenu({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-8 shrink-0 px-0"
          aria-label={label}
        >
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          className="z-50 min-w-52 rounded-lg border border-border-strong bg-surface p-1.5 shadow-lg"
        >
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const deviceLabel = (device: Device) => (device.name ? `${device.name} (${device.ip})` : device.ip);

/** A few names, then "and N more". */
function someNames(names: string[], show = 8): string {
  return names.length <= show
    ? names.join(", ")
    : `${names.slice(0, show).join(", ")} and ${names.length - show} more`;
}

function TextEditor({
  inventory,
  text,
  busy,
  onChange,
  onSave,
  onCancel,
}: {
  inventory: Inventory;
  text: string;
  busy: boolean;
  onChange: (next: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const [reviewing, setReviewing] = useState(false);
  // Checked as you type, with the same reader the server uses, so the line numbers match.
  const read = useMemo(() => {
    let n = 0;
    return fromText(text, inventory, () => `new-${++n}`);
  }, [text, inventory]);
  const current = useMemo(
    () => ({ groups: inventory.groups, devices: inventory.devices }),
    [inventory],
  );
  const diff = useMemo(() => diffInventory(current, read.inventory), [current, read.inventory]);
  const nothing =
    !diff.added.length &&
    !diff.removed.length &&
    !diff.changed.length &&
    !diff.groupsAdded.length &&
    !diff.groupsRemoved.length;
  const bad = read.problems.length > 0;

  return (
    <Panel title="Edit as text">
      <div className="flex flex-col gap-3">
        <p className="text-xs leading-relaxed text-muted">
          One device per line: <span className="font-mono">name IP type vendor</span>. The name is
          optional and so is the vendor. Types:{" "}
          <span className="font-mono">
            {allTypes(inventory)
              .map((type) => type.id)
              .join(", ")}
          </span>
          . Vendors:{" "}
          <span className="font-mono">
            {[...BUILTIN_VENDORS, ...(inventory.vendors ?? [])]
              .map((vendor) => vendor.id)
              .join(", ")}
          </span>
          . New ones are added under Types and vendors. A line{" "}
          <span className="font-mono">## Name</span> starts a group,{" "}
          <span className="font-mono">### Name</span> a group inside it,{" "}
          <span className="font-mono">####</span> one deeper, and so on.{" "}
          <span className="font-mono">##</span> alone goes back to no group. A line starting with a
          single <span className="font-mono">#</span> is a comment: it is ignored and not kept.
          Saving replaces the whole list, and you see what changes first.
        </p>
        <Textarea
          value={text}
          onChange={(event) => {
            onChange(event.target.value);
            setReviewing(false);
          }}
          rows={16}
          spellCheck={false}
          aria-invalid={bad || undefined}
          aria-describedby="devices-text-check"
          className="font-mono text-[13px]"
        />
        <div id="devices-text-check" aria-live="polite" className="flex flex-col gap-1 text-xs">
          {bad ? (
            <div className="rounded-md border border-down/40 bg-down/5 px-3 py-2 text-down">
              <p className="font-medium">
                {read.problems.length === 1
                  ? "1 line needs fixing"
                  : `${read.problems.length} lines need fixing`}{" "}
                before you can save:
              </p>
              <ul className="mt-1 list-disc pl-5">
                {read.problems.slice(0, 10).map((problem) => (
                  <li key={problem}>{problem}</li>
                ))}
                {read.problems.length > 10 ? <li>…and {read.problems.length - 10} more.</li> : null}
              </ul>
            </div>
          ) : (
            <p className="text-muted">
              {read.inventory.devices.length} device{read.inventory.devices.length === 1 ? "" : "s"}{" "}
              in {read.inventory.groups.length} group
              {read.inventory.groups.length === 1 ? "" : "s"}. Every line reads correctly.
            </p>
          )}
          {read.notes.slice(0, 5).map((note) => (
            <p key={note} className="text-idle">
              {note}
            </p>
          ))}
        </div>

        {reviewing && !bad ? (
          <div
            className="rounded-md border border-border-strong bg-raised px-3 py-2.5 text-sm"
            role="region"
            aria-label="What saving changes"
          >
            {nothing ? (
              <p>Nothing changes: the list is the same as the saved one.</p>
            ) : (
              <>
                <p className="font-medium">Saving this list will:</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[13px]">
                  {diff.added.length ? (
                    <li>
                      <span className="text-up">add {diff.added.length}</span>:{" "}
                      {someNames(diff.added.map(deviceLabel))}
                    </li>
                  ) : null}
                  {diff.changed.length ? (
                    <li>
                      change {diff.changed.length}:{" "}
                      {someNames(
                        diff.changed.map(
                          (item) =>
                            `${deviceLabel(item.after)}, new ${item.what.join(" and ")}${item.what.includes("group") ? ` (${groupPath(read.inventory, item.after.groupId) || "no group"})` : ""}`,
                        ),
                      )}
                    </li>
                  ) : null}
                  {diff.removed.length ? (
                    <li>
                      <span className="text-down">remove {diff.removed.length}</span>:{" "}
                      {someNames(diff.removed.map(deviceLabel))}
                    </li>
                  ) : null}
                  {diff.groupsAdded.length ? (
                    <li>
                      add group{diff.groupsAdded.length === 1 ? "" : "s"}{" "}
                      {someNames(diff.groupsAdded)}
                    </li>
                  ) : null}
                  {diff.groupsRemoved.length ? (
                    <li>
                      remove group{diff.groupsRemoved.length === 1 ? "" : "s"}{" "}
                      {someNames(diff.groupsRemoved)}
                    </li>
                  ) : null}
                </ul>
              </>
            )}
          </div>
        ) : null}

        <div className="flex gap-2">
          {reviewing && !bad ? (
            <>
              <Button type="button" disabled={busy || nothing} onClick={onSave}>
                {busy ? "Saving…" : "Save the list"}
              </Button>
              <Button type="button" variant="secondary" onClick={() => setReviewing(false)}>
                Back to editing
              </Button>
            </>
          ) : (
            <>
              <Button type="button" disabled={bad} onClick={() => setReviewing(true)}>
                Review changes
              </Button>
              <Button type="button" variant="secondary" onClick={onCancel}>
                Cancel
              </Button>
            </>
          )}
        </div>
      </div>
    </Panel>
  );
}
