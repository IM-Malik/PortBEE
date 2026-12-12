import path from "node:path";
import { DEFAULT_THEME, themeOf, type ThemeId } from "./types.ts";
import { readJsonFile, withFileLock, writeJsonFile } from "../files/json-file.server.ts";

/**
 * data/appearance.json: each person's own theme. Everyone who hasn't picked one gets Honey. (A
 * default for everyone, set by the owner in earlier versions, is no longer used.)
 */
type Stored = { default?: string; v?: number; users?: Record<string, string> };

const file = () => path.join(process.cwd(), "data", "appearance.json");

/** No file yet: nothing set. A file that can't be read throws, so a save never replaces it (C-1). */
async function read(): Promise<Stored> {
  return readJsonFile<Stored>(file(), () => ({}));
}

/** Read, change and write this file one change at a time (C-2). */
function locked<T>(work: () => Promise<T>): Promise<T> {
  return withFileLock(file(), work);
}

async function write(next: Stored) {
  await writeJsonFile(file(), next, { mode: 0o644 });
}

export type Appearance = { mine: ThemeId | null; theme: ThemeId };

/** What `username` sees: their own choice (an old one moved to its new name), else Honey. */
export async function appearanceFor(username: string | null): Promise<Appearance> {
  const stored = await read();
  const mine = themeOf(username ? stored.users?.[username] : undefined);
  return { mine, theme: mine ?? DEFAULT_THEME };
}

/** A person's own theme; null goes back to the default. */
export async function setUserTheme(username: string, theme: ThemeId | null): Promise<Appearance> {
  await locked(async () => {
    const stored = await read();
    const users = { ...stored.users };
    if (theme) users[username] = theme;
    else delete users[username];
    await write({ ...stored, users });
  });
  return appearanceFor(username);
}
