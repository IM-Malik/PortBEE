import { cn } from "@/lib/utils";

/** An on/off switch with its state written beside it. */
export function Switch({
  checked,
  onChange,
  label,
  disabled,
  busy,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** What it switches, for screen readers. */
  label: string;
  disabled?: boolean;
  /** A change is being saved. */
  busy?: boolean;
}) {
  return (
    <label
      className={cn(
        "flex items-center gap-2 text-sm",
        disabled ? "cursor-default" : "cursor-pointer",
      )}
    >
      <span className={checked ? "font-medium text-up" : "text-muted"}>
        {busy ? "Saving…" : checked ? "On" : "Off"}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled || busy}
        onClick={() => onChange(!checked)}
        className={cn(
          "pn-switch relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-50",
          checked ? "bg-up-led" : "bg-border-strong",
        )}
      >
        <span
          className={cn(
            "absolute top-0.5 size-4 rounded-full bg-white shadow transition-[left]",
            checked ? "left-[1.125rem]" : "left-0.5",
          )}
        />
      </button>
    </label>
  );
}
