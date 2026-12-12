import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  addFavorite,
  cleanFavorites,
  removeFavorite,
  updateFavorite,
  type AddResult,
} from "./logic.ts";
import type { FavoritePort, NewFavorite } from "./types.ts";

const filePath = path.join(process.cwd(), "data", "favorites.json");

export async function loadFavorites(): Promise<FavoritePort[]> {
  try {
    return cleanFavorites(JSON.parse(await readFile(filePath, "utf8")));
  } catch {
    return [];
  }
}

/** Write to a temp file and rename, so a crash mid-write can never leave a half-written list. */
async function save(list: FavoritePort[]): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify({ favorites: list }, null, 2), "utf8");
  await rename(temp, filePath);
}

// Two people saving at the same moment must not overwrite each other: one change at a time.
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => undefined);
  return run;
}

export function addOne(input: NewFavorite, user: string): Promise<AddResult> {
  return exclusive(async () => {
    const result = addFavorite(await loadFavorites(), input, user, new Date(), randomUUID());
    if (result.added) await save(result.list);
    return result;
  });
}

export function updateOne(
  id: string,
  change: { label: string; note: string },
): Promise<FavoritePort[]> {
  return exclusive(async () => {
    const list = updateFavorite(await loadFavorites(), id, change);
    await save(list);
    return list;
  });
}

export function removeOne(id: string): Promise<FavoritePort[]> {
  return exclusive(async () => {
    const list = removeFavorite(await loadFavorites(), id);
    await save(list);
    return list;
  });
}
