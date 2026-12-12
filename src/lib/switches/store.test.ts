import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

// The store reads ./data from the working folder, so each test gets its own folder.
async function freshStore(files: Record<string, unknown>) {
  const dir = await mkdtemp(path.join(tmpdir(), "switches-"));
  await mkdir(path.join(dir, "data"));
  for (const [name, body] of Object.entries(files)) {
    await writeFile(path.join(dir, "data", name), JSON.stringify(body));
  }
  process.chdir(dir);
  const store = await import(`./store.server.ts?${dir}`);
  return { dir, store };
}

test("joins the two old lists once, Switch lookup names win, and scrubs an old login", async () => {
  const { dir, store } = await freshStore({
    "macfind.json": {
      switches: ["core-1 10.0.0.1", "access-1 10.0.0.2"],
      username: "u",
      password: "p",
    },
    "portsec.json": { switches: ["acc-one 10.0.0.2", "access-9 10.0.0.9"] },
  });
  assert.deepEqual(await store.loadSwitches(), [
    "core-1 10.0.0.1",
    "access-1 10.0.0.2",
    "access-9 10.0.0.9",
  ]);
  const old = JSON.parse(await readFile(path.join(dir, "data", "macfind.json"), "utf8"));
  assert.equal("password" in old, false);
  await store.saveSwitches(["core-1 10.0.0.1"]);
  assert.deepEqual(
    await store.loadSwitches(),
    ["core-1 10.0.0.1"],
    "old files are not merged again",
  );
});

test("blocks growing past the limit but keeps an already-larger list working", async () => {
  const twelve = Array.from({ length: 12 }, (_, i) => `sw${i} 10.1.0.${i}`);
  const { store } = await freshStore({ "macfind.json": { switches: twelve } });
  assert.equal((await store.loadSwitches()).length, 12);
  await store.saveSwitches(twelve.slice(0, 11));
  await assert.rejects(
    store.saveSwitches([...twelve.slice(0, 11), "new 10.9.9.9"]),
    /up to 10 devices/,
  );
  await store.saveSwitches(twelve.slice(0, 10));
  await assert.rejects(
    store.saveSwitches([...twelve.slice(0, 10), "new 10.9.9.9"]),
    /up to 10 devices/,
  );
});

test("fresh install starts empty; checks only reach saved switches", async () => {
  const { store } = await freshStore({});
  assert.deepEqual(await store.loadSwitches(), []);
  await store.saveSwitches(["a 10.2.0.1"]);
  assert.deepEqual(await store.onlySavedSwitches(["10.2.0.1"]), ["a 10.2.0.1"]);
  await assert.rejects(store.onlySavedSwitches(["10.2.0.99"]), /not in the device list/);
});
