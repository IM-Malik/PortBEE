/** A saved backup file, split into its header and one section per command. */
export type ParsedBackup = {
  /** "! PortBee config backup of …" lines at the top. */
  header: string[];
  sections: { command: string; output: string }[];
};

export function sectionsOf(body: string): { command: string; output: string }[] {
  const out: { command: string; output: string }[] = [];
  const marks = [...body.matchAll(/^! ===== (.+?) =====$/gm)];
  marks.forEach((mark, i) => {
    const start = (mark.index ?? 0) + mark[0].length + 1;
    const end = i + 1 < marks.length ? (marks[i + 1].index ?? body.length) : body.length;
    out.push({ command: mark[1], output: body.slice(start, end).replace(/\n+$/, "") });
  });
  return out;
}

export function parseBackup(text: string): ParsedBackup {
  const first = text.search(/^! ===== /m);
  const head = first < 0 ? text : text.slice(0, first);
  const header = head
    .split("\n")
    .map((line) => line.replace(/^!\s?/, "").trim())
    .filter(Boolean);
  const sections = sectionsOf(text);
  // Older or unusual files without section markers: show the whole file as one section.
  return { header, sections: sections.length ? sections : [{ command: "backup", output: text }] };
}
