import { DEFAULT_THEME, OLD_THEMES, themeOf, THEME_STORAGE_KEY, type ThemeId } from "./types";

/** When the look was last changed on this page (picked, or set from the server). */
let changedAt = 0;

/** Puts a theme on the page and remembers it in this browser for the next first paint. */
export function applyTheme(theme: ThemeId | null | undefined) {
  if (typeof document === "undefined") return;
  changedAt = Date.now();
  const next = themeOf(theme) ?? DEFAULT_THEME;
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // Storage blocked: the theme still applies, it just is not remembered.
  }
}

/**
 * Runs in <head> before the page paints, so a saved theme shows at once instead of flashing the
 * Honey look first. Kept tiny and self-contained (it is inlined as text).
 */
// "portcurse-theme": the key from before the rename, so the look doesn't flash back for one page load.
// Old theme names are moved to their new ones here too.
export const THEME_BOOT_SCRIPT = `try{var t=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)})||localStorage.getItem("portcurse-theme");var o=${JSON.stringify(OLD_THEMES)};if(t&&o[t])t=o[t];if(t)document.documentElement.dataset.theme=t}catch(e){}`;

/**
 * The theme the server says this person has, from a request started at `askedAt`. Skipped when
 * the look was changed on this page after that request went out: a slow answer must never undo
 * a pick made meanwhile.
 */
export function applyThemeFrom(theme: ThemeId | null | undefined, askedAt: number) {
  if (!theme || changedAt > askedAt) return;
  applyTheme(theme);
}
