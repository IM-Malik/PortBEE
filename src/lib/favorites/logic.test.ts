import assert from "node:assert/strict";
import test from "node:test";
import { addFavorite, cleanFavorites, portKey, removeFavorite, updateFavorite } from "./logic.ts";

const now = new Date("2026-10-21T10:00:00Z");
const base = { switchIp: "10.3.20.1", switchName: "access-1", port: "Gi1/0/5" };

test("same switch and port is the same key however it was typed", () => {
  assert.equal(portKey("10.3.20.1", "Gi1/0/5"), portKey(" 10.3.20.1 ", "gi 1/0/5"));
  assert.notEqual(portKey("10.3.20.1", "Gi1/0/5"), portKey("10.3.20.2", "Gi1/0/5"));
});

test("adds a favourite with who and when", () => {
  const result = addFavorite([], { ...base, mac: "aa:bb:cc:dd:ee:ff" }, "malik", now, "id1");
  assert.equal(result.added, true);
  assert.equal(result.favorite.addedBy, "malik");
  assert.equal(result.favorite.addedAt, now.toISOString());
  assert.equal(result.favorite.mac, "aa:bb:cc:dd:ee:ff");
  assert.equal(result.list.length, 1);
});

test("saving the same port again does not duplicate it", () => {
  const first = addFavorite([], base, "malik", now, "id1");
  const again = addFavorite(first.list, { ...base, port: "gi1/0/5" }, "sara", now, "id2");
  assert.equal(again.added, false);
  assert.equal(again.favorite.id, "id1");
  assert.equal(again.list.length, 1);
});

test("a switch name falls back to its address and blank ports are refused", () => {
  const result = addFavorite(
    [],
    { switchIp: "10.1.1.1", switchName: "", port: "Fa0/1" },
    "m",
    now,
    "x",
  );
  assert.equal(result.favorite.switchName, "10.1.1.1");
  assert.throws(() => addFavorite([], { ...base, port: "  " }, "m", now, "x"));
});

test("update changes only the label and note", () => {
  const { list } = addFavorite([], base, "malik", now, "id1");
  const next = updateFavorite(list, "id1", { label: "Lobby camera", note: "PoE, do not shut" });
  assert.equal(next[0].label, "Lobby camera");
  assert.equal(next[0].port, "Gi1/0/5");
  assert.throws(() => updateFavorite(list, "missing", { label: "", note: "" }));
});

test("remove drops one entry", () => {
  const a = addFavorite([], base, "m", now, "a");
  const b = addFavorite(a.list, { ...base, port: "Gi1/0/6" }, "m", now, "b");
  assert.deepEqual(
    removeFavorite(b.list, "a").map((row) => row.id),
    ["b"],
  );
});

test("loading skips damaged entries and duplicates", () => {
  const cleaned = cleanFavorites({
    favorites: [
      { id: "1", switchIp: "10.0.0.1", port: "Gi1/0/1" },
      { id: "2", switchIp: "10.0.0.1", port: "gi1/0/1" },
      { id: "3", switchIp: "", port: "Gi1/0/2" },
      "junk",
      null,
    ],
  });
  assert.deepEqual(
    cleaned.map((row) => row.id),
    ["1"],
  );
  assert.deepEqual(cleanFavorites(null), []);
});
