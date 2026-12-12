import { createContext, useCallback, useContext, useState } from "react";
import type { Params } from "@/lib/nav/search";

/**
 * What a tool has open inside it (a tab, a view, a filter, an item), kept in the address so the
 * browser's Back button, reloads and links reach the same place. The page shell provides this;
 * a tool asks for its own place by name (a tool id, or "settings:<section>").
 */
export type Nav = {
  /** What is open in a place. A tool that isn't on screen keeps what it had. */
  params: (place: string) => Params;
  /**
   * Changes what is open in a place: a value to set it, undefined to clear it. Adds a step to the
   * browser's history, or swaps the current one with `replace` (for filters and the like).
   * A place that isn't on screen only remembers it.
   */
  update: (place: string, patch: Record<string, string | undefined>, replace?: boolean) => void;
};

export const NavContext = createContext<Nav | null>(null);

/** What is open in a place, and how to change it. Without the page shell (a test), it is kept in the component. */
export function useNavParams(
  place: string,
): [Params, (patch: Record<string, string | undefined>, replace?: boolean) => void] {
  const nav = useContext(NavContext);
  const [local, setLocal] = useState<Params>({});
  const localUpdate = useCallback((patch: Record<string, string | undefined>) => {
    setLocal((prev) =>
      Object.fromEntries(
        Object.entries({ ...prev, ...patch }).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      ),
    );
  }, []);
  if (!nav) return [local, localUpdate];
  return [nav.params(place), (patch, replace) => nav.update(place, patch, replace)];
}

/**
 * One choice from a list (a tab, a view). The first value is the default and is left out of the
 * address; anything else in the address, or nothing, shows the default.
 */
export function useNavChoice<T extends string>(
  place: string,
  key: string,
  values: readonly T[],
  fallback: T,
): [T, (next: T, replace?: boolean) => void] {
  const [params, update] = useNavParams(place);
  const raw = params[key];
  const value = values.find((item) => item === raw) ?? fallback;
  return [
    value,
    (next, replace) => update({ [key]: next === fallback ? undefined : next }, replace),
  ];
}

/** One short piece of text (an item's name or address), or undefined when none is open. */
export function useNavText(
  place: string,
  key: string,
): [string | undefined, (next: string | undefined, replace?: boolean) => void] {
  const [params, update] = useNavParams(place);
  return [params[key], (next, replace) => update({ [key]: next }, replace)];
}
