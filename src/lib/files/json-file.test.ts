import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Each test module runs in its own folder: the stores below read data/ under the working folder.
const dir = await mkdtemp(path.join(tmpdir(), "json-file-"));
process.chdir(dir);
process.env.GATE_SECRET = "test-secret-test-secret";
const { DataFileError, readJsonFile, updateJsonFile, writeJsonFile } =
  await import("./json-file.server.ts");

test("missing reads as the fallback; broken or empty is an error, never 'empty'", async () => {
  const file = path.join(dir, "a.json");
  assert.deepEqual(await readJsonFile(file, () => ({ fresh: true })), { fresh: true });
  await writeFile(file, '{"nets": [ {"id": "x"');
  await assert.rejects(
    readJsonFile(file, () => ({})),
    (err: unknown) =>
      err instanceof DataFileError &&
      /a\.json can't be read \(it isn't valid JSON\)/.test(String(err)),
  );
  await writeFile(file, "");
  await assert.rejects(
    readJsonFile(file, () => ({})),
    /it is empty/,
  );
  // A change refuses to run on a broken file, so nothing is written over it.
  await assert.rejects(
    updateJsonFile(
      file,
      () => ({}),
      () => ({ wiped: true }),
    ),
  );
  assert.equal(await readFile(file, "utf8"), "");
});

test("writes are whole and private; no temporary files are left", async () => {
  const file = path.join(dir, "b", "settings.json");
  await writeJsonFile(file, { a: 1 });
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { a: 1 });
  assert.deepEqual(await readdir(path.dirname(file)), ["settings.json"]);
});

test("changes to one file at the same moment all apply, none is lost (C-2)", async () => {
  const file = path.join(dir, "counter.json");
  await Promise.all(
    Array.from({ length: 25 }, (_, i) =>
      updateJsonFile(
        file,
        () => ({ seen: [] as number[] }),
        async (current) => {
          await new Promise((resolve) => setTimeout(resolve, Math.random() * 5));
          return { seen: [...current.seen, i] };
        },
      ),
    ),
  );
  const saved = JSON.parse(await readFile(file, "utf8")) as { seen: number[] };
  assert.equal(saved.seen.length, 25);
});

test("IPAM: a broken file is never replaced by an empty list (C-1); edits at the same moment all land", async () => {
  const { updateNets, loadNets } = await import("../ipam/store.server.ts");
  await mkdir(path.join(dir, "data"), { recursive: true });
  const ipam = path.join(dir, "data", "ipam.json");
  // Cut off mid-write, as an old in-place save after a power cut could leave it.
  await writeFile(
    ipam,
    '{"nets":[{"id":"n1","cidr":"10.0.0.0/24","name":"Core","vlan":"","parentId":null,"scannedAt":null,"hosts":[]},{"id":"n2"',
  );
  await assert.rejects(loadNets(), /ipam\.json can't be read/);
  await assert.rejects(
    updateNets((nets) => [
      ...nets,
      {
        id: "n9",
        cidr: "10.9.0.0/24",
        name: "",
        vlan: "",
        parentId: null,
        scannedAt: null,
        hosts: [],
      },
    ]),
  );
  assert.match(await readFile(ipam, "utf8"), /"n2"$/, "the broken file is left as it was");

  await writeFile(
    ipam,
    JSON.stringify({
      nets: [
        {
          id: "n1",
          cidr: "10.0.0.0/24",
          name: "Core",
          vlan: "",
          parentId: null,
          scannedAt: null,
          hosts: [],
        },
      ],
    }),
  );
  // A note and a scan result saved at the same moment: both stay.
  await Promise.all([
    updateNets((nets) =>
      nets.map((net) => ({
        ...net,
        addresses: { "10.0.0.5": { note: "printer", reserved: false } },
      })),
    ),
    updateNets((nets) => nets.map((net) => ({ ...net, scannedAt: "2026-12-01T00:00:00.000Z" }))),
  ]);
  const [net] = await loadNets();
  assert.equal(net.scannedAt, "2026-12-01T00:00:00.000Z");
  assert.equal(net.addresses?.["10.0.0.5"]?.note, "printer");
});

test("users: GATE_USER never replaces a users file that can't be read (C-5); two new users at once both stay", async () => {
  const usersFile = path.join(dir, "data", "users.json");
  await writeFile(usersFile, '[{"username":"owner1","hash":"x","role":"owner"},{"usern');
  process.env.GATE_USER = "scripted";
  process.env.GATE_PASSWORD = "scripted-password-1";
  const session = await import("../gate/session.server.ts");
  await assert.rejects(session.listUsers(), /users\.json can't be read/);
  assert.match(await readFile(usersFile, "utf8"), /owner1/, "the accounts are still there");

  await writeFile(
    usersFile,
    JSON.stringify([{ username: "owner1", hash: "x", created: null, role: "owner" }]),
  );
  await Promise.all([
    session.addUser("first-new", "first-password-1"),
    session.addUser("second-new", "second-password-1"),
  ]);
  const names = (await session.listUsers()).map((user) => user.username).sort();
  assert.deepEqual(names, ["first-new", "owner1", "second-new"]);
  delete process.env.GATE_USER;
  delete process.env.GATE_PASSWORD;
});

test("reads of an unchanged file come from memory, but never stale or shared (E-1)", async () => {
  const file = path.join(dir, "cached.json");
  await writeJsonFile(file, { users: ["a"] });
  const first = await readJsonFile<{ users: string[] }>(file, () => ({ users: [] }));
  first.users.push("changed by a caller");
  assert.deepEqual(
    await readJsonFile(file, () => ({})),
    { users: ["a"] },
    "a caller's change doesn't leak into the next read",
  );
  // Changed by something else (an admin's editor): seen at once.
  await writeFile(file, JSON.stringify({ users: ["a", "b"] }));
  assert.deepEqual(await readJsonFile(file, () => ({})), { users: ["a", "b"] });
  // Saved through PortBee: seen at once.
  await writeJsonFile(file, { users: ["c"] });
  assert.deepEqual(await readJsonFile(file, () => ({})), { users: ["c"] });
});
