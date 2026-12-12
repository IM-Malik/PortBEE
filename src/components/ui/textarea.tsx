import * as React from "react";
import { cn } from "@/lib/utils";
import { fieldClass } from "./input";

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => {
  return (
    <textarea
      ref={ref}
      className={cn(fieldClass, "resize-y px-3 py-2.5 font-mono leading-relaxed", className)}
      {...props}
    />
  );
});
Textarea.displayName = "Textarea";
