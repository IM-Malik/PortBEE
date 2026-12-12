type Listener = (text: string) => void;

let pending: string | null = null;
const listeners = new Set<Listener>();

/** Send the typed MAC list to the format panel and ask the page to open it. */
export function sendToFormatter(text: string) {
  pending = text;
  for (const listener of listeners) listener(text);
  window.dispatchEvent(new CustomEvent("portbee:open-mac"));
}

export function onFormatterInput(listener: Listener): () => void {
  listeners.add(listener);
  if (pending !== null) listener(pending);
  return () => listeners.delete(listener);
}
