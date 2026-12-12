import { cn } from "@/lib/utils";

/** A row of radio choices that looks like one control. */
export function Segmented<T extends string>({
  name,
  label,
  value,
  options,
  onChange,
  mono = false,
}: {
  name: string;
  label: string;
  value: T;
  options: { id: T; label: string }[];
  onChange: (next: T) => void;
  mono?: boolean;
}) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5">
      <legend className="mb-1.5 text-[13px] font-medium text-fg">{label}</legend>
      <div className="inline-flex flex-wrap gap-1 rounded-md border border-border bg-raised p-1">
        {options.map((option) => (
          <label
            key={option.id}
            className={cn(
              "cursor-pointer rounded px-3 py-1.5 text-sm transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-accent",
              mono && "font-mono text-[13px]",
              value === option.id
                ? "bg-surface font-medium text-fg shadow-panel ring-1 ring-border"
                : "text-muted hover:text-fg",
            )}
          >
            <input
              type="radio"
              name={name}
              checked={value === option.id}
              onChange={() => onChange(option.id)}
              className="sr-only"
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
