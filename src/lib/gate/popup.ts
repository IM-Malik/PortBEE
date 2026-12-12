/**
 * Single sign-on in a separate window, used when a sign-in ends while a page is open: the company's
 * sign-in happens over there, and the page here keeps everything.
 *
 * The page opening the window leaves a mark for a few minutes. The callback page, landing in that
 * window, sees the mark, tells the page (BroadcastChannel, or a storage event where that is missing)
 * and closes itself. If the provider cut the link between the two windows, the page still notices:
 * it asks the server every few seconds and whenever it gets focus.
 */
export const POPUP_NAME = "portbee-sso";
const MARK = "portbee.sso-popup";
const SIGNAL = "portbee.sso-done";
const CHANNEL = "portbee-sign-in";
const FRESH_MS = 15 * 60_000;

function store(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function startPopupSignIn(): void {
  store()?.setItem(MARK, String(Date.now()));
}

export function stopPopupSignIn(): void {
  store()?.removeItem(MARK);
}

/** On the callback page: is this the sign-in window a page opened? */
export function isPopupSignIn(): boolean {
  const at = Number(store()?.getItem(MARK) ?? 0);
  const fresh = at > 0 && Date.now() - at < FRESH_MS;
  // A normal tab (no opener, not our window name) that signs in later is never treated as the window.
  return fresh && (window.opener !== null || window.name === POPUP_NAME);
}

/** On the callback page, once signed in: tell the page that opened the window. */
export function announcePopupSignIn(): void {
  stopPopupSignIn();
  try {
    const channel = new BroadcastChannel(CHANNEL);
    channel.postMessage("signed-in");
    channel.close();
  } catch {
    // No BroadcastChannel: the storage event below reaches the other window instead.
  }
  store()?.setItem(SIGNAL, String(Date.now()));
}

/** On the page waiting for the window: calls `onSignedIn` when the window says it is done. */
export function listenForPopupSignIn(onSignedIn: () => void): () => void {
  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = () => onSignedIn();
  } catch {
    channel = null;
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === SIGNAL) onSignedIn();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    channel?.close();
    window.removeEventListener("storage", onStorage);
  };
}
