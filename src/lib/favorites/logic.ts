import { MAX_FAVORITES, type FavoritePort, type NewFavorite } from "./types.ts";

/** Same switch and same port is the same favourite, however it was typed (Gi1/0/1, gi1/0/1, Gi 1/0/1). */
export function portKey(switchIp: string, port: string): string {
  return `${switchIp.trim().toLowerCase()}|${port.replace(/\s+/g, "").toLowerCase()}`;
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** Reads whatever is in the file and keeps only well-formed entries. */
export function cleanFavorites(raw: unknown): FavoritePort[] {
  const rows = Array.isArray((raw as { favorites?: unknown } | null)?.favorites)
    ? (raw as { favorites: unknown[] }).favorites
    : [];
  const seen = new Set<string>();
  const out: FavoritePort[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const item = row as Partial<Record<keyof FavoritePort, unknown>>;
    const switchIp = text(item.switchIp, 120);
    const port = text(item.port, 40);
    const id = text(item.id, 60);
    if (!switchIp || !port || !id) continue;
    const key = portKey(switchIp, port);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id,
      switchIp,
      switchName: text(item.switchName, 120),
      port,
      label: text(item.label, 80),
      note: text(item.note, 300),
      mac: text(item.mac, 40),
      addedBy: text(item.addedBy, 80),
      addedAt: text(item.addedAt, 40),
    });
  }
  return out;
}

export type AddResult = { list: FavoritePort[]; favorite: FavoritePort; added: boolean };

/** Adds a favourite, or returns the one that is already there for that switch and port. */
export function addFavorite(
  list: FavoritePort[],
  input: NewFavorite,
  user: string,
  now: Date,
  id: string,
): AddResult {
  const switchIp = input.switchIp.trim();
  const port = input.port.trim();
  if (!switchIp || !port) throw new Error("Choose a switch and enter a port.");
  const key = portKey(switchIp, port);
  const existing = list.find((row) => portKey(row.switchIp, row.port) === key);
  if (existing) return { list, favorite: existing, added: false };
  if (list.length >= MAX_FAVORITES)
    throw new Error(`You can keep up to ${MAX_FAVORITES} favourite ports.`);
  const favorite: FavoritePort = {
    id,
    switchIp,
    switchName: text(input.switchName, 120) || switchIp,
    port: port.slice(0, 40),
    label: text(input.label, 80),
    note: text(input.note, 300),
    mac: text(input.mac, 40),
    addedBy: user,
    addedAt: now.toISOString(),
  };
  return { list: [...list, favorite], favorite, added: true };
}

export function updateFavorite(
  list: FavoritePort[],
  id: string,
  change: { label: string; note: string },
): FavoritePort[] {
  if (!list.some((row) => row.id === id)) throw new Error("That favourite no longer exists.");
  return list.map((row) =>
    row.id === id ? { ...row, label: text(change.label, 80), note: text(change.note, 300) } : row,
  );
}

export function removeFavorite(list: FavoritePort[], id: string): FavoritePort[] {
  return list.filter((row) => row.id !== id);
}
