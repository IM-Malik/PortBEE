/**
 * CHANGELOG.md, read as a list of releases: `## 1.2.0` headings (newest first), with the notes
 * under each. "· for licensed customers" in a heading marks a fix for an older line that only paying
 * customers get. Used by npm run release to make releases.json, which Settings → Updates reads.
 */

/**
 * @typedef {{ version: string; line: "all" | "licensed"; notes: string }} ChangelogEntry
 * @typedef {{ version: string; released: string; line: "all" | "licensed"; notes: string; file: string; url: string; sha256: string | null }} ReleaseEntry
 */

/** @param {string} text @returns {ChangelogEntry[]} */
export function readChangelog(text) {
  /** @type {ChangelogEntry[]} */
  const out = [];
  let current = /** @type {ChangelogEntry | null} */ (null);
  for (const line of text.split(/\r?\n/)) {
    const heading = /^##\s+(\d+\.\d+\.\d+)\b(.*)$/.exec(line);
    if (heading) {
      current = {
        version: heading[1],
        line: /licensed/i.test(heading[2]) ? "licensed" : "all",
        notes: "",
      };
      out.push(current);
    } else if (current) {
      current.notes += `${line}\n`;
    }
  }
  return out.map((entry) => ({ ...entry, notes: entry.notes.trim() }));
}

/** "1.10.0" vs "1.9.2": negative, zero or positive, like a sort comparator. @param {string} a @param {string} b */
export function compareVersions(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}
