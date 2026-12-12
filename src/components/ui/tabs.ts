import { useLayoutEffect, type KeyboardEvent, type RefObject } from "react";

/**
 * Keyboard support for a row of tabs (role="tablist" with role="tab" children): the arrow keys move
 * to the next or previous tab and open it, Home and End go to the first and last. Only the open tab
 * is in the Tab order (give each tab tabIndex={active ? 0 : -1}).
 */
export function onTabKeys(event: KeyboardEvent<HTMLElement>) {
  const list = event.currentTarget;
  const tabs = [...list.querySelectorAll<HTMLElement>('[role="tab"]')].filter(
    (tab) =>
      tab.closest('[role="tablist"]') === list && tab.getAttribute("aria-disabled") !== "true",
  );
  const at = tabs.indexOf(document.activeElement as HTMLElement);
  if (at < 0 || !tabs.length) return;
  const vertical = list.getAttribute("aria-orientation") === "vertical";
  const step: Record<string, number | undefined> = vertical
    ? { ArrowDown: at + 1, ArrowUp: at - 1 }
    : { ArrowRight: at + 1, ArrowLeft: at - 1 };
  const to = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : step[event.key];
  if (to === undefined) return;
  event.preventDefault();
  const tab = tabs[(to + tabs.length) % tabs.length];
  tab.focus();
  tab.click();
}

/** Keeps the open tab visible in a tab row that scrolls sideways (narrow screens). */
export function useOpenTabInView(ref: RefObject<HTMLElement | null>, open: unknown) {
  useLayoutEffect(() => {
    const list = ref.current;
    const tab = list?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!list || !tab || list.scrollWidth <= list.clientWidth) return;
    const left = tab.offsetLeft - list.offsetLeft;
    if (left < list.scrollLeft) list.scrollLeft = left - 16;
    else if (left + tab.offsetWidth > list.scrollLeft + list.clientWidth)
      list.scrollLeft = left + tab.offsetWidth - list.clientWidth + 16;
  }, [ref, open]);
}

/**
 * The look of a tab row under a page or panel heading: one line that scrolls sideways when it doesn't
 * fit (instead of pushing the page wider), with the underline drawn inside so nothing is clipped.
 */
export const tabRowClass =
  "flex gap-1 overflow-x-auto overscroll-x-contain shadow-[inset_0_-1px_0_var(--color-border)] [scrollbar-width:thin]";
export const tabClass =
  "pn-tab flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2 text-sm transition-colors";
