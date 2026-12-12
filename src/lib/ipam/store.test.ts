import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

process.chdir(await mkdtemp(path.join(tmpdir(), "ipam-store-")));
const { loadNets, updateNets, backupCurrent } = await import("./store.server.ts");
import type { IpamNet } from "./types.ts";

const net = (id: string, cidr: string): IpamNet => ({
  id,
  cidr,
  name: id,
  vlan: "",
  parentId: null,
  scannedAt: null,
  hosts: [],
});

test("IPAM from before (one data/ipam.json) is split into a file per network once, and the old file kept (E-2)", async () => {
  await mkdir("data");
  await writeFile(
    path.join("data", "ipam.json"),
    JSON.stringify({
      nets: [net("a", "10.0.0.0/24"), net("b", "10.0.1.0/24"), net("odd id/1", "10.0.2.0/24")],
    }),
  );
  const nets = await loadNets();
  assert.deepEqual(
    nets.map((row) => row.id),
    ["a", "b", "odd id/1"],
    "same networks, same order",
  );
  assert.deepEqual(JSON.parse(await readFile(path.join("data", "ipam", "index.json"), "utf8")), {
    nets: ["a", "b", "odd id/1"],
  });
  assert.equal((await readdir(path.join("data", "ipam", "nets"))).length, 3);
  await assert.rejects(stat(path.join("data", "ipam.json")), "the old file moved away…");
  assert.ok(
    (await readdir(path.join("data", "backups"))).some((name) =>
      name.startsWith("ipam-before-split-"),
    ),
    "…into data/backups, untouched",
  );
});

test("a change rewrites only its own network; adding, deleting and reordering keep the index right (E-2)", async () => {
  const file = (id: string) => path.join("data", "ipam", "nets", `${id}.json`);
  const before = (await stat(file("b"))).mtimeMs;
  await new Promise((resolve) => setTimeout(resolve, 20));
  // A scan result on network a.
  await updateNets((nets) =>
    nets.map((row) => (row.id === "a" ? { ...row, scannedAt: "2026-12-05T00:00:00.000Z" } : row)),
  );
  assert.equal((await stat(file("b"))).mtimeMs, before, "network b's file wasn't touched");
  assert.equal(JSON.parse(await readFile(file("a"), "utf8")).scannedAt, "2026-12-05T00:00:00.000Z");
  assert.doesNotMatch(await readFile(file("a"), "utf8"), /\n/, "written without indentation");

  await updateNets((nets) => [...nets.filter((row) => row.id !== "b"), net("c", "10.0.3.0/24")]);
  assert.deepEqual(
    (await loadNets()).map((row) => row.id),
    ["a", "odd id/1", "c"],
  );
  await assert.rejects(stat(file("b")), "a deleted network's file goes");

  // A crash left a file the index doesn't list: ignored, and tidied by the next change.
  await writeFile(file("stray"), JSON.stringify(net("stray", "10.9.9.0/24")));
  assert.equal(
    (await loadNets()).some((row) => row.id === "stray"),
    false,
  );
  await updateNets((nets) => nets.map((row) => ({ ...row, name: `${row.name}!` })));
  await assert.rejects(stat(file("stray")));

  // A copy of everything before a restore, in the old one-file shape.
  const copy = await backupCurrent();
  assert.deepEqual(
    JSON.parse(await readFile(copy!, "utf8")).nets.map((row: IpamNet) => row.id),
    ["a", "odd id/1", "c"],
  );
});
