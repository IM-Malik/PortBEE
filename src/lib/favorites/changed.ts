const EVENT = "portbee:favorites-changed";

/** Tell every open panel that the favourites list changed, so each one reloads it. */
export function announceFavoritesChanged() {
  window.dispatchEvent(new CustomEvent(EVENT));
}

export function onFavoritesChanged(listener: () => void): () => void {
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
