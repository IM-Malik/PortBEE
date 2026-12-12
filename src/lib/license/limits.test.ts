import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

// Someone writes more items into the data files than the Community edition allows (or a license
// ended). Everything stays saved and visible, but only the first ones within the limit work.
// Each store reads its file path when first imported, so the server folder is made first.
const dir = await mkdtemp(path.join(tmpdir(), "limits-"));
await mkdir(path.join(dir, "data"));
process.chdir(dir);
const write = (file: string, value: unknown) =>
  writeFile(path.join(dir, "data", file), JSON.stringify(value));

test("the first items within the limit work; the rest are locked", async () => {
  const { isLocked, withinLimit } = await import("../edition.ts");
  const items = Array.from({ length: 30 }, (_, i) => i);
  assert.equal(withinLimit(items, 25).length, 25);
  assert.equal(withinLimit(items, null).length, 30, "unlimited");
  assert.equal(isLocked(24, 25), false);
  assert.equal(isLocked(25, 25), true);
  assert.equal(isLocked(1000, null), false);
});

test("devices past the limit are not backed up, searched or checked", async () => {
  await write("switches.json", {
    switches: Array.from({ length: 12 }, (_, i) => `sw${i} 10.1.0.${i}`),
  });
  await write("backup-devices.json", {
    vendors: {},
    extra: [{ name: "fw", ip: "10.2.0.1", vendor: "fortigate" }],
  });
  const { activeSwitches, onlySavedSwitches } = await import("../switches/store.server.ts");
  const { backupLines, onlyBackupDevices } = await import("../backups/devices.server.ts");

  assert.equal((await activeSwitches()).length, 10);
  assert.deepEqual(await onlySavedSwitches(["sw9 10.1.0.9"]), ["sw9 10.1.0.9"]);
  await assert.rejects(onlySavedSwitches(["sw10 10.1.0.10"]), /over the Community edition limit/);

  // Shared switches come first, so the firewall after them is past the limit too.
  const lines = await backupLines();
  assert.equal(lines.length, 10);
  assert.ok(!lines.some((line) => line.includes("10.2.0.1")));
  await assert.rejects(onlyBackupDevices(["10.2.0.1"]), /fw \(10\.2\.0\.1, FortiGate\) is over/);
});

test("certificates and licenses past the limit get no edits, site checks or alerts", async () => {
  const at = new Date().toISOString();
  const licenses = Array.from({ length: 30 }, (_, i) => ({
    id: `l${i}`,
    name: `License ${i}`,
    kind: "support" as const,
    vendor: "",
    appliesTo: "",
    serial: "",
    contract: "",
    quantity: "",
    starts: "",
    expires: "2020-01-01",
    companyId: null,
    notes: "",
    updated: at,
  }));
  await write("renewals.json", { certs: [], licenses, companies: [] });
  const { currentLimits } = await import("./store.server.ts");
  const { loadRenewals, saveLicense, withinRenewalLimit } =
    await import("../renewals/store.server.ts");
  const { dueAlerts } = await import("../renewals/alerts.server.ts");
  const limits = await currentLimits();

  const { id: _id, updated: _updated, ...fields } = licenses[29];
  await assert.rejects(
    saveLicense({ ...fields, id: "l29", notes: "edited" }, limits),
    /License 29 is over/,
  );
  const { id: _id0, updated: _updated0, ...first } = licenses[0];
  await saveLicense({ ...first, id: "l0", notes: "edited" }, limits);

  const active = withinRenewalLimit(await loadRenewals(), limits.renewals);
  assert.equal(active.licenses.length, 25);
  // All 30 have expired, but only the 25 within the limit are announced.
  assert.equal(dueAlerts(active, {}, new Date()).lines.length, 25);
});

test("Pro allows 250 certificates and licenses; Enterprise has no limit", async () => {
  const { limitsFor } = await import("./store.server.ts");
  const key = (plan: string, extra = {}) => ({
    state: "active" as const,
    daysLeft: 200,
    license: {
      v: 1 as const,
      id: "t",
      customer: "Test",
      plan,
      switches: null,
      subnets: null,
      features: [],
      issued: "2026-01-01",
      expires: "2027-12-31",
      ...extra,
    },
  });
  assert.equal(limitsFor(key("pro")).renewals, 250);
  assert.equal(limitsFor(key("enterprise")).renewals, null);
  assert.equal(limitsFor(key("pro", { renewals: 400 })).renewals, 400, "a key's own limit wins");
});
