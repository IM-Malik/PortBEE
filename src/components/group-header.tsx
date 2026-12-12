import { ChevronDown, ChevronRight, Folder } from "lucide-react";
import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/**
 * The header of a group of switches: a fold button with the group's name and how many of its
 * switches are ticked, and a tick box that selects or clears them all.
 */
export function GroupHeader({
  name,
  open,
  onOpenChange,
  total,
  ticked,
  usable,
  onTickAll,
  className,
}: {
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  total: number;
  /** How many of the group's switches are ticked, and how many can be. */
  ticked: number;
  usable: number;
  onTickAll: (on: boolean) => void;
  className?: string;
}) {
  const box = useRef<HTMLInputElement>(null);
  const label = name;
  // Some ticked, not all: the box shows a dash.
  useEffect(() => {
    if (box.current) box.current.indeterminate = ticked > 0 && ticked < usable;
  }, [ticked, usable]);

  return (
    <div className={cn("flex items-center gap-2 rounded-md bg-raised/70 px-1.5 py-1", className)}>
      <input
        ref={box}
        type="checkbox"
        checked={usable > 0 && ticked === usable}
        disabled={usable === 0}
        onChange={(event) => onTickAll(event.target.checked)}
        className="size-4 accent-accent"
        aria-label={`Select every switch in ${label}`}
      />
      <button
        type="button"
        onClick={() => onOpenChange(!open)}
        aria-expanded={open}
        className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-sm font-medium text-fg"
      >
        {open ? (
          <ChevronDown className="size-4 shrink-0 text-muted" aria-hidden="true" />
        ) : (
          <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden="true" />
        )}
        <Folder className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
        <span className="truncate">{label}</span>
        <span className="ml-auto shrink-0 pl-2 text-xs font-normal tabular-nums text-muted">
          {ticked}/{total}
        </span>
      </button>
    </div>
  );
}
