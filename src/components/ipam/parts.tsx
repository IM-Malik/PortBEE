import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/panel";
import type { IpamNet } from "@/lib/ipam/types";
import { cn } from "@/lib/utils";
import { selectClass } from "./styles";

export type EditFields = { cidr: string; name: string; vlan: string; parentId: string | null };

export function Stat({
  label,
  value,
  small = false,
}: {
  label: string;
  value: string;
  small?: boolean;
}) {
  return (
    <div className="bg-surface px-3.5 py-3">
      <p className="text-xs text-muted">{label}</p>
      <p
        className={cn(
          "mt-0.5 font-semibold tabular-nums text-fg",
          small ? "text-sm leading-6" : "text-lg",
        )}
      >
        {value}
      </p>
    </div>
  );
}

export function UsageBar({ percent, small = false }: { percent: number; small?: boolean }) {
  return (
    <div
      className={cn("w-full overflow-hidden rounded-full bg-raised", small ? "h-1" : "h-2")}
      aria-hidden="true"
    >
      <div
        className="h-full rounded-full bg-accent"
        style={{ width: `${percent > 0 ? Math.max(percent, 1.5) : 0}%` }}
      />
    </div>
  );
}

function childIds(id: string, nets: IpamNet[]): string[] {
  const out: string[] = [];
  const walk = (parentId: string) => {
    for (const row of nets) {
      if (row.parentId !== parentId) continue;
      out.push(row.id);
      walk(row.id);
    }
  };
  walk(id);
  return out;
}

export function EditForm({
  net,
  nets,
  onSave,
  onCancel,
}: {
  net: IpamNet;
  nets: IpamNet[];
  onSave: (fields: EditFields) => void;
  onCancel: () => void;
}) {
  const [cidr, setCidr] = useState(net.cidr);
  const [name, setName] = useState(net.name);
  const [vlan, setVlan] = useState(net.vlan);
  const [parentId, setParentId] = useState(net.parentId ?? "");
  const blocked = new Set([net.id, ...childIds(net.id, nets)]);
  return (
    <form
      className="mb-5 grid grid-cols-1 gap-x-3 gap-y-3.5 rounded-md border border-border bg-raised/50 p-4 sm:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSave({ cidr, name, vlan, parentId: parentId || null });
      }}
    >
      <Field label="Network">
        <Input
          value={cidr}
          onChange={(event) => setCidr(event.target.value)}
          spellCheck={false}
          className="font-mono"
        />
      </Field>
      <Field label="Name">
        <Input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Name"
          spellCheck={false}
        />
      </Field>
      <Field label="VLAN">
        <Input
          value={vlan}
          onChange={(event) => setVlan(event.target.value)}
          placeholder="VLAN"
          spellCheck={false}
        />
      </Field>
      <Field label="Parent">
        <select
          value={parentId}
          onChange={(event) => setParentId(event.target.value)}
          className={selectClass}
        >
          <option value="">No parent</option>
          {nets
            .filter((row) => !blocked.has(row.id))
            .map((row) => (
              <option key={row.id} value={row.id}>
                {row.cidr}
                {row.name ? ` · ${row.name}` : ""}
              </option>
            ))}
        </select>
      </Field>
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" size="sm">
          Save
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
