import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ACTION_NAMES } from "./types.ts";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sources(full);
    return /\.(ts|tsx)$/.test(name) && !name.includes(".test.") ? [full] : [];
  });
}

/** Every action code passed as the first argument of audit(...) or the renewals log(...) helper. */
function usedCodes(): Map<string, string> {
  const found = new Map<string, string>();
  for (const file of sources(SRC)) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/\b(?:audit|log)\(\s*/g)) {
      let depth = 0;
      let end = match.index + match[0].length;
      for (; end < text.length; end++) {
        const ch = text[end];
        if ("([{".includes(ch)) depth++;
        else if (")]}".includes(ch)) {
          if (depth === 0) break;
          depth--;
        } else if (ch === "," && depth === 0) break;
      }
      const first = text.slice(match.index + match[0].length, end);
      for (const code of first.matchAll(/"([a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+|setup)"/g))
        found.set(code[1], path.relative(SRC, file));
    }
  }
  return found;
}

test("every audit action has a plain name in the Audit log", () => {
  const used = usedCodes();
  assert.ok(used.size > 40, `found ${used.size} codes; the scan should find them all`);
  const missing = [...used]
    .filter(([code]) => !ACTION_NAMES[code])
    .map(([code, file]) => `${code} (${file})`);
  assert.deepEqual(missing, [], "add these to ACTION_NAMES in src/lib/audit/types.ts");
});
