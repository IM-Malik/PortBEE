import { useCallback, useEffect, useState } from "react";
import { getInventory } from "./functions";
import type { InventoryView } from "./types";

const EVENT = "portbee:devices-changed";

/** Tell every open tool that the device inventory changed, so each one shows the new list. */
export function announceDevicesChanged(view: InventoryView) {
  window.dispatchEvent(new CustomEvent<InventoryView>(EVENT, { detail: view }));
}

/**
 * The device inventory, kept up to date while the page is open: a change on the Devices page shows
 * in every tool at once. `onChange` runs with each new inventory (first load included).
 */
export function useInventory(onChange?: (view: InventoryView) => void) {
  const [view, setView] = useState<InventoryView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const adopt = useCallback(
    (next: InventoryView) => {
      setView(next);
      onChange?.(next);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller's latest onChange is not needed; tools pass a stable one.
    [],
  );

  const reload = useCallback(async () => {
    try {
      adopt(await getInventory());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the device list.");
    }
  }, [adopt]);

  useEffect(() => {
    void reload();
    const handler = (event: Event) => adopt((event as CustomEvent<InventoryView>).detail);
    window.addEventListener(EVENT, handler);
    return () => window.removeEventListener(EVENT, handler);
  }, [reload, adopt]);

  return { view, error, reload, adopt };
}
