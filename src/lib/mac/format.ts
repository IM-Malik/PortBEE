export type MacStyle = "colon" | "dash" | "cisco";

export function formatMacLine(raw: string, style: MacStyle, upper: boolean): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const hex = trimmed.replace(/[^0-9a-fA-F]/g, "");
  if (hex.length !== 12) return trimmed;
  const body = upper ? hex.toUpperCase() : hex.toLowerCase();
  if (style === "cisco") return `${body.slice(0, 4)}.${body.slice(4, 8)}.${body.slice(8, 12)}`;
  const pairs = body.match(/.{2}/g) ?? [];
  return pairs.join(style === "dash" ? "-" : ":");
}

export function formatMacText(text: string, style: MacStyle, upper: boolean): string {
  return text
    .split(/\r?\n/)
    .map((line) => formatMacLine(line, style, upper))
    .join("\n");
}
