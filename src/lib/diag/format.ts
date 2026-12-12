/** "<1 ms", "4.2 ms", "37 ms". */
export function formatMs(value: number): string {
  if (value < 1) return "<1 ms";
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ms`;
}
