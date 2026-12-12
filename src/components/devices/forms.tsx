import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Panel } from "@/components/ui/panel";
import { groupAndBelow, groupsInOrder } from "@/lib/devices/tree";
import type { Device, Inventory } from "@/lib/devices/types";
import {
  BUILTIN_TYPES,
  BUILTIN_VENDORS,
  nameProblem,
  slugOf,
  vendorChoiceOf,
} from "@/lib/devices/kinds";

const selectClass =
  "h-9 w-full min-w-0 rounded-md border border-border-strong bg-surface px-2 text-sm text-fg";

/** A group drop-down with every group indented under its parent. `skip` leaves out a group and everything inside it. */
function GroupSelect({
  inventory,
  value,
  onChange,
  skip,
  noneLabel,
  label,
}: {
  inventory: Inventory;
  value: string | null;
  onChange: (id: string | null) => void;
  skip?: string;
  noneLabel: string;
  label: string;
}) {
  const hidden = skip ? groupAndBelow(inventory, skip) : new Set<string>();
  return (
    <select
      value={value ?? ""}
      onChange={(event) => onChange(event.target.value || null)}
      className={selectClass}
      aria-label={label}
    >
      <option value="">{noneLabel}</option>
      {groupsInOrder(inventory)
        .filter((item) => !hidden.has(item.group.id))
        .map((item) => (
          <option key={item.group.id} value={item.group.id}>
            {"   ".repeat(item.depth)}
            {item.group.name}
          </option>
        ))}
    </select>
  );
}

/** What the device form saves: the vendor is a choice (see kinds.ts), "" for none. */
export type DeviceFields = {
  name: string;
  ip: string;
  type: string;
  vendor: string;
  groupId: string | null;
};

const ADD = "__add";

/** Add a device, or change one (name, IP, type, vendor, group). */
export function DeviceForm({
  inventory,
  editing,
  groupId,
  busy,
  onSave,
  onCancel,
  onAddKind,
}: {
  inventory: Inventory;
  /** The device being changed; null adds one. */
  editing: Device | null;
  /** The group a new device goes in. */
  groupId: string | null;
  busy: boolean;
  onSave: (device: DeviceFields) => void;
  onCancel: () => void;
  /** Adds a type or vendor to the lists; returns the problem, or null once added. */
  onAddKind: (kind: "type" | "vendor", name: string) => Promise<string | null>;
}) {
  const [name, setName] = useState(editing?.name ?? "");
  const [ip, setIp] = useState(editing?.ip ?? "");
  const [type, setType] = useState(editing?.type ?? "");
  const [vendor, setVendor] = useState(editing ? vendorChoiceOf(editing) : "");
  const [group, setGroup] = useState<string | null>(editing ? editing.groupId : groupId);
  // Adding a type or vendor right here, without leaving the form.
  const [adding, setAdding] = useState<"type" | "vendor" | null>(null);
  const [newName, setNewName] = useState("");
  const [addProblem, setAddProblem] = useState<string | null>(null);
  const [addBusy, setAddBusy] = useState(false);

  const startAdding = (kind: "type" | "vendor") => {
    setAdding(kind);
    setNewName("");
    setAddProblem(null);
  };
  async function addKind() {
    if (!adding) return;
    const problem = nameProblem(inventory, adding, newName);
    if (problem) {
      setAddProblem(problem);
      return;
    }
    setAddBusy(true);
    const failed = await onAddKind(adding, newName.trim());
    setAddBusy(false);
    if (failed) {
      setAddProblem(failed);
      return;
    }
    if (adding === "type") setType(slugOf(newName));
    else setVendor(slugOf(newName));
    setAdding(null);
  }

  const missing = !ip.trim()
    ? "Type the IP address first."
    : !type
      ? "Choose the device's type first."
      : null;
  return (
    <Panel title={editing ? `Edit ${editing.name || editing.ip}` : "Add a device"}>
      <form
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_11rem_11rem_1fr] lg:items-start"
        onSubmit={(event) => {
          event.preventDefault();
          if (!adding) onSave({ name, ip, type, vendor, groupId: group });
        }}
      >
        <Field label="Name" hint="Optional, like access-1.">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            spellCheck={false}
            autoFocus
          />
        </Field>
        <Field label="IP address or hostname" hint="Like 10.1.0.11 or sw1.corp.local.">
          <Input
            value={ip}
            onChange={(event) => setIp(event.target.value)}
            spellCheck={false}
            className="font-mono"
          />
        </Field>
        <Field label="Type">
          <select
            value={type}
            onChange={(event) =>
              event.target.value === ADD ? startAdding("type") : setType(event.target.value)
            }
            className={selectClass}
            required
          >
            <option value="" disabled>
              Choose a type
            </option>
            {BUILTIN_TYPES.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
            {inventory.types?.length ? (
              <optgroup label="Added">
                {inventory.types.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
            <option value={ADD}>Add a type…</option>
          </select>
        </Field>
        <Field label="Vendor" hint="Optional. MAC Lookup and Port Inspector need Cisco.">
          <select
            value={vendor}
            onChange={(event) =>
              event.target.value === ADD ? startAdding("vendor") : setVendor(event.target.value)
            }
            className={selectClass}
          >
            <option value="">None</option>
            {BUILTIN_VENDORS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.short}
              </option>
            ))}
            {inventory.vendors?.length ? (
              <optgroup label="Added">
                {inventory.vendors.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
            <option value={ADD}>Add a vendor…</option>
          </select>
        </Field>
        <Field label="Group">
          <GroupSelect
            inventory={inventory}
            value={group}
            onChange={setGroup}
            noneLabel="No group"
            label="Group"
          />
        </Field>
        {adding ? (
          <div className="col-span-full flex flex-col gap-1.5 rounded-md border border-border bg-raised p-3">
            <span className="text-[13px] font-medium text-fg">
              {adding === "type" ? "New type" : "New vendor"}
            </span>
            <div className="flex flex-wrap gap-2">
              <Input
                value={newName}
                onChange={(event) => {
                  setNewName(event.target.value);
                  setAddProblem(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void addKind();
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    setAdding(null);
                  }
                }}
                placeholder={adding === "type" ? "Access point" : "Juniper"}
                aria-label={adding === "type" ? "New type" : "New vendor"}
                aria-invalid={addProblem ? true : undefined}
                maxLength={40}
                className="max-w-xs"
                autoFocus
              />
              <Button
                type="button"
                disabled={addBusy || !newName.trim()}
                onClick={() => void addKind()}
              >
                {adding === "type" ? "Add type" : "Add vendor"}
              </Button>
              <Button type="button" variant="secondary" onClick={() => setAdding(null)}>
                Cancel
              </Button>
            </div>
            {addProblem ? (
              <span className="text-xs text-down">{addProblem}</span>
            ) : (
              <span className="text-xs text-muted">
                {adding === "type"
                  ? "Everyone can then pick it for any device."
                  : "Config Backups treat it like any SSH device; the other tools need Cisco."}
              </span>
            )}
          </div>
        ) : null}
        <div className="col-span-full flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            disabled={busy || Boolean(missing) || Boolean(adding)}
            whyDisabled={!busy && (adding ? `Add the ${adding} or cancel first.` : missing)}
          >
            {editing ? "Save" : "Add"}
          </Button>
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Panel>
  );
}

/** Add a group, or rename and move one. */
export function GroupForm({
  inventory,
  editing,
  parentId,
  busy,
  onSave,
  onCancel,
}: {
  inventory: Inventory;
  /** The group being changed; null adds one. */
  editing: { id: string; name: string; parentId: string | null } | null;
  parentId: string | null;
  busy: boolean;
  onSave: (name: string, parentId: string | null) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(editing?.name ?? "");
  const [parent, setParent] = useState<string | null>(editing ? editing.parentId : parentId);
  return (
    <Panel title={editing ? `Change group "${editing.name}"` : "Add a group"}>
      <form
        className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
        onSubmit={(event) => {
          event.preventDefault();
          onSave(name, parent);
        }}
      >
        <Field label="Name">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Building A"
            maxLength={60}
            autoFocus
          />
        </Field>
        <Field label="Inside">
          <GroupSelect
            inventory={inventory}
            value={parent}
            onChange={setParent}
            skip={editing?.id}
            noneLabel="Top level (no parent group)"
            label="Inside"
          />
        </Field>
        <div className="flex gap-2">
          <Button
            type="submit"
            disabled={busy || !name.trim()}
            whyDisabled={!busy && "Give the group a name first."}
          >
            {editing ? "Save" : "Add"}
          </Button>
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Panel>
  );
}
