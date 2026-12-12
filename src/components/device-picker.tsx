import { Lock, Settings2 } from "lucide-react";
import { useMemo } from "react";
import { GroupHeader } from "@/components/group-header";
import { Badge } from "@/components/ui/badge";
import { buildTree, devicesUnder, type TreeNode } from "@/lib/devices/tree";
import type { Device, InventoryView } from "@/lib/devices/types";
import { lockedIpsOf, openDevicesPage } from "@/lib/devices/picker";
import { useFoldedGroups } from "@/lib/switches/use-folded-groups";
import { vendorName } from "@/lib/devices/kinds";
import { useCan } from "@/lib/users/me";
import { cn } from "@/lib/utils";

/**
 * Pick devices from the inventory: devices in no group first, then each group, folding, with
 * subgroups inside it as deep as they go. A group's tick box selects everything under it.
 * The list itself is edited on the Devices page; "Manage devices" goes there.
 */
export function DevicePicker({
  view,
  selected,
  onChange,
  foldKey,
  include = () => true,
  why,
  showVendor = false,
  className,
}: {
  view: InventoryView;
  selected: string[];
  onChange: (next: string[]) => void;
  /** Names this picker, so each tool remembers its own folded groups. */
  foldKey: string;
  /** Which devices this tool lists at all (MAC Lookup: Cisco only). Groups with none are hidden. */
  include?: (device: Device) => boolean;
  /** Why a listed device cannot be picked here, or null when it can. Locked devices are handled already. */
  why?: (device: Device) => string | null;
  showVendor?: boolean;
  className?: string;
}) {
  const folds = useFoldedGroups(foldKey);
  const canManage = useCan("devices", "manage");
  const locked = useMemo(() => lockedIpsOf(view), [view]);
  const tree = useMemo(() => buildTree(view), [view]);
  const blocked = (device: Device) =>
    locked.has(device.ip) ? `Over the ${view.limitName} limit.` : (why?.(device) ?? null);
  const pickable = (device: Device) => include(device) && !blocked(device);
  const listed = view.devices.filter(include);
  const usable = listed.filter(pickable);
  const ticked = usable.filter((device) => selected.includes(device.ip)).length;

  function tick(devices: Device[], on: boolean) {
    const ips = devices.filter(pickable).map((device) => device.ip);
    onChange(on ? [...new Set([...selected, ...ips])] : selected.filter((ip) => !ips.includes(ip)));
  }

  const row = (device: Device, depth: number) => {
    const reason = blocked(device);
    return (
      <label
        key={device.ip}
        className={cn(
          "flex items-center gap-2 rounded px-1.5 py-1 text-sm",
          reason ? "text-muted" : "text-fg hover:bg-raised",
        )}
        style={{ paddingLeft: `${0.375 + depth * 1.25}rem` }}
        title={reason ?? undefined}
      >
        <input
          type="checkbox"
          checked={!reason && selected.includes(device.ip)}
          disabled={Boolean(reason)}
          onChange={(event) => tick([device], event.target.checked)}
          className="size-4 shrink-0"
        />
        {locked.has(device.ip) ? (
          <Lock
            className="size-3 shrink-0 text-down"
            aria-label={`Over the ${view.limitName} limit`}
          />
        ) : null}
        <span className="min-w-0 truncate">{device.name || device.ip}</span>
        {device.name ? (
          <span className="shrink-0 font-mono text-xs text-muted">{device.ip}</span>
        ) : null}
        {showVendor && device.vendor !== "cisco" ? (
          <Badge className="ml-auto shrink-0">{vendorName(view, device) || "No vendor"}</Badge>
        ) : null}
      </label>
    );
  };

  const group = (node: TreeNode): React.ReactNode => {
    const all = devicesUnder(node).filter(include);
    if (!all.length) return null;
    const open = folds.isOpen(node.group.id);
    return (
      <div key={node.group.id} className="flex flex-col gap-0.5">
        <div style={{ paddingLeft: `${node.depth * 1.25}rem` }}>
          <GroupHeader
            name={node.group.name}
            open={open}
            onOpenChange={(next) => folds.setOpen(node.group.id, next)}
            total={all.length}
            ticked={all.filter((device) => pickable(device) && selected.includes(device.ip)).length}
            usable={all.filter(pickable).length}
            onTickAll={(on) => tick(all, on)}
          />
        </div>
        {open ? (
          <>
            {node.devices.filter(include).map((device) => row(device, node.depth + 1))}
            {node.children.map(group)}
          </>
        ) : null}
      </div>
    );
  };

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border pb-1.5 text-xs text-muted">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={usable.length > 0 && ticked === usable.length}
            disabled={usable.length === 0}
            onChange={(event) => tick(listed, event.target.checked)}
            className="size-4 accent-accent"
            aria-label="Select all"
          />
          {ticked} of {listed.length} selected
        </label>
        {canManage ? (
          <button
            type="button"
            onClick={openDevicesPage}
            className="ml-auto inline-flex items-center gap-1 text-accent hover:underline"
          >
            <Settings2 className="size-3.5" aria-hidden="true" />
            Manage devices
          </button>
        ) : null}
      </div>
      {listed.length === 0 ? (
        <p className="py-2 text-xs text-muted">
          {canManage ? (
            <>
              No devices yet. Add them on the{" "}
              <button
                type="button"
                onClick={openDevicesPage}
                className="text-accent hover:underline"
              >
                Devices page
              </button>
              .
            </>
          ) : (
            "No devices yet. Ask an admin to add them on the Devices page."
          )}
        </p>
      ) : (
        <div className="flex flex-col gap-0.5">
          {tree.devices.filter(include).map((device) => row(device, 0))}
          {tree.groups.map(group)}
        </div>
      )}
    </div>
  );
}
