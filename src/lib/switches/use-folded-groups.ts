import { useCallback, useEffect, useState } from "react";

/**
 * Which groups are folded shut in one list, remembered in this browser. Groups start open.
 * `key` names the list, so each tool keeps its own.
 */
export function useFoldedGroups(key: string) {
  const storageKey = `portbee.folded-groups.${key}`;
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  // Read after the first render, so the page the server sends matches the first one in the browser.
  useEffect(() => {
    try {
      const stored = JSON.parse(window.localStorage.getItem(storageKey) ?? "[]") as unknown;
      if (Array.isArray(stored))
        setFolded(new Set(stored.filter((item): item is string => typeof item === "string")));
    } catch {
      // Nothing remembered.
    }
  }, [storageKey]);

  const setOpen = useCallback(
    (group: string, open: boolean) => {
      setFolded((prev) => {
        const next = new Set(prev);
        if (open) next.delete(group);
        else next.add(group);
        try {
          window.localStorage.setItem(storageKey, JSON.stringify([...next]));
        } catch {
          // Storage can be blocked; the groups then simply start open next time.
        }
        return next;
      });
    },
    [storageKey],
  );

  return { isOpen: (group: string) => !folded.has(group), setOpen };
}
