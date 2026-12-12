import { Check, Pencil, Trash2, X } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel } from "@/components/ui/panel";
import type { InventoryChange } from "@/lib/devices/functions";
import { BUILTIN_TYPES, BUILTIN_VENDORS, nameProblem } from "@/lib/devices/kinds";
import type { Device, Inventory, NamedKind } from "@/lib/devices/types";

type Kind = "type" | "vendor";

/**
 * Devices → Types and vendors: the built-in ones, and the ones people added, which can be renamed
 * or removed (once no device uses them).
 */
export function KindsPanel({
  inventory,
  busy,
  onChange,
  onClose,
}: {
  inventory: Inventory;
  busy: boolean;
  /** Saves a change; returns the problem, or null once saved. */
  onChange: (change: InventoryChange) => Promise<string | null>;
  onClose: () => void;
}) {
  const typeCount = (id: string) => inventory.devices.filter((device) => device.type === id).length;
  const vendorCount = (id: string, builtin: boolean) =>
    inventory.devices.filter((device: Device) =>
      builtin ? !device.customVendor && device.vendor === id : device.customVendor === id,
    ).length;
  return (
    <Panel
      title="Types and vendors"
      actions={
        <Button type="button" variant="secondary" size="sm" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <KindList
          kind="type"
          inventory={inventory}
          builtin={BUILTIN_TYPES.map((type) => ({ ...type, count: typeCount(type.id) }))}
          added={(inventory.types ?? []).map((type) => ({ ...type, count: typeCount(type.id) }))}
          busy={busy}
          onChange={onChange}
          help="Every device has a type. Add your own, like Access point or UPS."
        />
        <KindList
          kind="vendor"
          inventory={inventory}
          builtin={BUILTIN_VENDORS.map((vendor) => ({
            id: vendor.id,
            name: vendor.short,
            count: vendorCount(vendor.id, true),
          }))}
          added={(inventory.vendors ?? []).map((vendor) => ({
            ...vendor,
            count: vendorCount(vendor.id, false),
          }))}
          busy={busy}
          onChange={onChange}
          help="Optional for each device. MAC Lookup and Port Inspector work with Cisco; Config Backups work with every vendor, added ones treated like any SSH device."
        />
      </div>
    </Panel>
  );
}

type Row = NamedKind & { count: number };

function KindList({
  kind,
  inventory,
  builtin,
  added,
  busy,
  onChange,
  help,
}: {
  kind: Kind;
  inventory: Inventory;
  builtin: Row[];
  added: Row[];
  busy: boolean;
  onChange: (change: InventoryChange) => Promise<string | null>;
  help: string;
}) {
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const title = kind === "type" ? "Types" : "Vendors";
  const devices = (n: number) => `${n} device${n === 1 ? "" : "s"}`;

  async function save(change: InventoryChange, after: () => void) {
    setProblem(null);
    const failed = await onChange(change);
    if (failed) setProblem(failed);
    else after();
  }
  async function add() {
    const local = nameProblem(inventory, kind, name);
    if (local) return setProblem(local);
    await save({ action: "add-kind", kind, name: name.trim() }, () => setName(""));
  }
  async function rename() {
    if (!renaming) return;
    const local = nameProblem(inventory, kind, renaming.name, renaming.id);
    if (local) return setProblem(local);
    await save({ action: "rename-kind", kind, id: renaming.id, name: renaming.name.trim() }, () =>
      setRenaming(null),
    );
  }

  return (
    <section className="flex flex-col gap-3" aria-label={title}>
      <div>
        <h3 className="text-sm font-semibold text-fg">{title}</h3>
        <p className="mt-0.5 text-xs leading-relaxed text-muted">{help}</p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {builtin.map((item) => (
          <Badge key={item.id} title={`Built in · ${devices(item.count)}`}>
            {item.name}
            {item.count ? <span className="ml-1 opacity-70">{item.count}</span> : null}
          </Badge>
        ))}
      </div>
      {added.length ? (
        <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
          {added.map((item) =>
            renaming?.id === item.id ? (
              <li key={item.id} className="flex items-center gap-2 px-2 py-1.5">
                <Input
                  value={renaming.name}
                  onChange={(event) => {
                    setRenaming({ ...renaming, name: event.target.value });
                    setProblem(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void rename();
                    if (event.key === "Escape") setRenaming(null);
                  }}
                  aria-label={`New name for ${item.name}`}
                  maxLength={40}
                  className="h-8"
                  autoFocus
                />
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  disabled={busy || !renaming.name.trim()}
                  onClick={() => void rename()}
                  aria-label="Save the name"
                >
                  <Check />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  onClick={() => setRenaming(null)}
                  aria-label="Cancel"
                >
                  <X />
                </Button>
              </li>
            ) : (
              <li key={item.id} className="flex items-center gap-2 px-3 py-1.5 text-sm">
                <span className="min-w-0 flex-1 truncate text-fg">{item.name}</span>
                <span className="shrink-0 text-xs text-muted">{devices(item.count)}</span>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  onClick={() => {
                    setRenaming({ id: item.id, name: item.name });
                    setProblem(null);
                  }}
                  aria-label={`Rename ${item.name}`}
                  title="Rename"
                >
                  <Pencil />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  disabled={busy || item.count > 0}
                  onClick={() =>
                    void save({ action: "delete-kind", kind, id: item.id }, () => undefined)
                  }
                  aria-label={`Remove ${item.name}`}
                  title={
                    item.count > 0
                      ? `${devices(item.count)} ${item.count === 1 ? "uses" : "use"} it. Change ${item.count === 1 ? "it" : "them"} first.`
                      : "Remove"
                  }
                  className="text-down"
                >
                  <Trash2 />
                </Button>
              </li>
            ),
          )}
        </ul>
      ) : null}
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <Input
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setProblem(null);
          }}
          placeholder={kind === "type" ? "Access point" : "Juniper"}
          aria-label={kind === "type" ? "New type" : "New vendor"}
          maxLength={40}
        />
        <Button type="submit" variant="secondary" disabled={busy || !name.trim()}>
          {kind === "type" ? "Add type" : "Add vendor"}
        </Button>
      </form>
      {problem ? <p className="text-xs text-down">{problem}</p> : null}
    </section>
  );
}
