/** The themes PortBee can wear. They change colours, fonts and lines only, never what the tools do. */
export const THEMES = [
  {
    id: "honey",
    name: "Honey",
    detail: "PortBee's colours: dark sidebar, light page. The default",
  },
  { id: "honey-dark", name: "Honey dark", detail: "PortBee's colours, all dark" },
  { id: "classic", name: "Classic", detail: "Calm blue and grey: dark sidebar, light page" },
  { id: "classic-dark", name: "Classic dark", detail: "Calm blue and grey, all dark" },
  { id: "bold", name: "Comic", detail: "Thick ink lines, flat friendly colour" },
  { id: "cards", name: "Notepad", detail: "Paper cards on a desk, highlighter and stamps" },
] as const;

export type ThemeId = (typeof THEMES)[number]["id"];

export const THEME_IDS = THEMES.map((theme) => theme.id) as [ThemeId, ...ThemeId[]];

/** Everyone starts on Honey; a theme someone picks is theirs from then on. */
export const DEFAULT_THEME: ThemeId = "honey";

export function isTheme(value: unknown): value is ThemeId {
  return typeof value === "string" && (THEME_IDS as string[]).includes(value);
}

/**
 * Themes from before there were only fixed light and dark versions: "follow the computer" and
 * the always-light versions become the theme with the dark sidebar and light page.
 */
export const OLD_THEMES: Record<string, ThemeId> = {
  "honey-light": "honey",
  system: "classic",
  "classic-light": "classic",
};

/** A saved theme as it is now (an old one moved to its new name); null when it isn't one. */
export function themeOf(value: unknown): ThemeId | null {
  if (isTheme(value)) return value;
  return typeof value === "string" ? (OLD_THEMES[value] ?? null) : null;
}

/** A theme's name as shown. */
export function themeName(theme: ThemeId): string {
  return THEMES.find((item) => item.id === theme)?.name ?? "Honey";
}

/** Where the browser remembers the last theme, so the page paints in it before anyone signs in. */
export const THEME_STORAGE_KEY = "portbee-theme";
