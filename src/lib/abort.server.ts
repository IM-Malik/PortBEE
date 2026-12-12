/**
 * Lets server work stop when the person presses Cancel in the browser.
 *
 * The browser sends its AbortSignal with the request. When Cancel is pressed the request is
 * dropped, and the signal returned here fires. Long jobs check it between steps and close
 * their connections, so a cancelled search does not keep going on the switch.
 */
export async function requestSignal(): Promise<AbortSignal | undefined> {
  const { getRequest } = await import("@tanstack/react-start/server");
  return getRequest().signal;
}

export class CancelledError extends Error {
  constructor() {
    super("Cancelled");
    this.name = "CancelledError";
  }
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new CancelledError();
}
