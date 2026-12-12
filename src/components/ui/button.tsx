import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "@radix-ui/react-slot";
import * as React from "react";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "pn-btn inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-[background-color,color,border-color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "pn-btn-default bg-accent text-accent-fg hover:bg-accent-hover",
        secondary:
          "pn-btn-secondary border border-border-strong bg-surface text-fg hover:bg-raised",
        ghost: "pn-btn-ghost text-muted hover:bg-raised hover:text-fg",
        destructive:
          "pn-btn-destructive border border-down/30 bg-down/10 text-down hover:bg-down/20",
      },
      size: {
        default: "h-9 px-3.5",
        sm: "h-8 px-2.5 text-[13px]",
        lg: "h-10 px-4",
        icon: "size-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
    /**
     * Why the button can't be pressed yet ("Add a host first."). Shown beside it while it is
     * disabled, and read out with it, so a greyed-out button never looks simply broken.
     */
    whyDisabled?: string | null | false;
  };

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, whyDisabled, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    const id = React.useId();
    const why = props.disabled && whyDisabled ? whyDisabled : null;
    const button = (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
        aria-describedby={
          why
            ? [props["aria-describedby"], id].filter(Boolean).join(" ")
            : props["aria-describedby"]
        }
      />
    );
    if (!why) return button;
    return (
      <>
        {button}
        <span id={id} className="pn-why self-center text-xs text-muted">
          {why}
        </span>
      </>
    );
  },
);
Button.displayName = "Button";
