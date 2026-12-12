export type FavoritePort = {
  id: string;
  switchIp: string;
  switchName: string;
  port: string;
  /** What this port is, in the person's own words. Often the only identifier it has. */
  label: string;
  note: string;
  /** The MAC that was on the port when it was saved from MAC Lookup, if it came from there. */
  mac: string;
  addedBy: string;
  addedAt: string;
};

export type NewFavorite = {
  switchIp: string;
  switchName: string;
  port: string;
  label?: string;
  note?: string;
  mac?: string;
};

export const MAX_FAVORITES = 1000;
