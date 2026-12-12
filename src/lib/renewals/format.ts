import { LICENSE_KINDS } from "./types";
import { friendlyError } from "../errors.ts";

/** "Mar 1, 2027" in the reader's own format. */
export function formatDate(iso: string): string {
  if (!iso) return "";
  const date = new Date(`${iso}T00:00:00`);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

export function errorText(err: unknown, fallback: string): string {
  return friendlyError(err, fallback);
}

/** Case-insensitive match of every word against the given texts. */
export function matches(query: string, ...texts: (string | undefined | null)[]): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = texts.filter(Boolean).join(" ").toLowerCase();
  return words.every((word) => hay.includes(word));
}

export const kindLabel = (kind: string) =>
  LICENSE_KINDS.find((item) => item.id === kind)?.label ?? kind;
