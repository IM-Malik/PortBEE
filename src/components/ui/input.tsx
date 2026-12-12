import * as React from "react";
import { cn } from "@/lib/utils";

export const fieldClass =
  "pn-field w-full rounded-md border border-field bg-surface text-sm text-fg outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-faint focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/25 disabled:cursor-not-allowed disabled:bg-raised disabled:opacity-60";

export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(({ className, type, ...props }, ref) => {
  return (
    <input type={type} ref={ref} className={cn(fieldClass, "h-9 px-3", className)} {...props} />
  );
});
Input.displayName = "Input";
