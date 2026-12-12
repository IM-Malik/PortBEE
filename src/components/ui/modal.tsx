import { useEffect, useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A window over the page that has to be answered: the page behind is dimmed and can't be clicked,
 * Esc or a click on the dimmed part closes it. Mount it when it should show, unmount to close.
 */
export function Modal({
  label,
  onClose,
  children,
  className,
  side = false,
}: {
  /** What the window is about, read out by screen readers. */
  label: string;
  /** Slide in from the right, full height, instead of sitting in the middle. */
  side?: boolean;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className={cn(
        "pn-modal overflow-visible bg-transparent p-0 text-fg backdrop:bg-black/55 backdrop:backdrop-blur-[2px]",
        side
          ? "pn-drawer my-0 ml-auto mr-0 h-dvh max-h-dvh w-[min(44rem,100vw)] max-w-none"
          : "m-auto max-h-[calc(100dvh-2rem)] w-[min(46rem,calc(100vw-2rem))]",
        className,
      )}
    >
      <div className={side ? "h-full overflow-auto" : "max-h-[calc(100dvh-2rem)] overflow-auto"}>
        {children}
      </div>
    </dialog>
  );
}
