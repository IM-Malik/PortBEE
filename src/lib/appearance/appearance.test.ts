import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

process.chdir(await mkdtemp(path.join(tmpdir(), "appearance-")));
const { appearanceFor, setUserTheme } = await import("./store.server.ts");
const { THEMES, isTheme, themeOf } = await import("./types.ts");

test("six fixed themes, Honey for everyone until they pick their own", async () => {
  assert.deepEqual(
    THEMES.map((theme) => theme.name),
    ["Honey", "Honey dark", "Classic", "Classic dark", "Comic", "Notepad"],
  );
  assert.deepEqual(await appearanceFor("malik"), { mine: null, theme: "honey" });
  await setUserTheme("malik", "cards");
  assert.equal((await appearanceFor("malik")).theme, "cards");
  assert.equal((await appearanceFor("sara")).theme, "honey", "someone else stays on Honey");
  await setUserTheme("malik", null);
  assert.equal((await appearanceFor("malik")).theme, "honey");
  assert.equal(isTheme("honey-light"), false);
});

test("old choices move to the new themes; an old default for everyone is no longer used", async () => {
  await mkdir("data", { recursive: true });
  await writeFile(
    path.join("data", "appearance.json"),
    JSON.stringify({
      default: "bold",
      v: 2,
      users: { a: "honey-light", b: "system", c: "classic-light", d: "classic-dark", e: "nope" },
    }),
  );
  assert.equal((await appearanceFor("a")).theme, "honey");
  assert.equal((await appearanceFor("b")).theme, "classic");
  assert.equal((await appearanceFor("c")).theme, "classic");
  assert.equal((await appearanceFor("d")).theme, "classic-dark");
  assert.deepEqual(await appearanceFor("e"), { mine: null, theme: "honey" });
  assert.equal((await appearanceFor("nobody")).theme, "honey", "the old default is ignored");
  assert.equal(themeOf("honey-light"), "honey");
  assert.equal(themeOf(42), null);
});
