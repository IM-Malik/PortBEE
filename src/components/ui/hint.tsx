import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A small mark that explains itself: the text shows on hover or keyboard focus, and a click (or
 * tap) opens it too, so it works on touch screens. Rendered above the page, so a table's edge
 * never cuts it off.
 */
export function Hint({
  text,
  label,
  children,
  className,
}: {
  text: ReactNode;
  label: string;
  children: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <TooltipPrimitive.Provider delayDuration={150}>
      <TooltipPrimitive.Root open={open} onOpenChange={setOpen}>
        <TooltipPrimitive.Trigger asChild>
          <button
            type="button"
            aria-label={label}
            // Radix closes a tooltip on pointer down; open it again on the click that follows.
            onClick={(event) => {
              event.preventDefault();
              setOpen(true);
            }}
            className={cn(
              "inline-flex cursor-help items-center rounded outline-offset-2",
              className,
            )}
          >
            {children}
          </button>
        </TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content
            sideOffset={6}
            onPointerDownOutside={() => setOpen(false)}
            className="z-50 max-w-64 rounded-md border border-border-strong bg-surface px-3 py-2 text-xs leading-relaxed text-fg shadow-lg"
          >
            {text}
            <TooltipPrimitive.Arrow className="fill-[var(--color-border-strong)]" />
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  );
}
