/**
 * Output from a command or a switch, kept to a sensible size (audit E-12): a device or a program
 * that never stops talking can't fill the server's memory. Keeps the start and the end, which is
 * where prompts and errors are.
 */
export const MAX_OUTPUT_CHARS = 4 * 1024 * 1024;

export function appendCapped(text: string, chunk: string, max = MAX_OUTPUT_CHARS): string {
  const next = text + chunk;
  if (next.length <= max) return next;
  const half = Math.floor(max / 2);
  return `${next.slice(0, half)}\n[... output cut: too long ...]\n${next.slice(-half)}`;
}
