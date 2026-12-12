/** True when an error just means the person pressed Cancel, so it should not be shown as a failure. */
export function isCancelled(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return (
    error instanceof Error && (error.name === "AbortError" || /\babort(ed)?\b/i.test(error.message))
  );
}
