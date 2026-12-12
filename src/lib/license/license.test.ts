import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  currentLimits,
  featuresFor,
  getLicenseStatus,
  installLicense,
  removeLicense,
  setPublicKeyForTests,
} from "./store.server.ts";
import { licenseState, verifyLicenseKey } from "./verify.server.ts";

const script = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../scripts/license/license.mjs",
);

// A throwaway key pair, made the way the owner's "keys" command makes one. The project's real public key is untouched.
async function ownerKeys() {
  const dir = await mkdtemp(path.join(tmpdir(), "owner-keys-"));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  await writeFile(
    path.join(dir, "private.pem"),
    privateKey.export({ type: "pkcs8", format: "pem" }),
  );
  const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  await writeFile(path.join(dir, "public.pem"), publicPem);
  return { dir, publicPem };
}

function issue(keysDir: string, ...args: string[]): string {
  const out = execFileSync(process.execPath, [script, "issue", "--keys", keysDir, ...args], {
    encoding: "utf8",
  });
  const key = out.split("\n").find((line) => line.startsWith("PB1."));
  assert.ok(key, out);
  return key;
}

/** A key signed directly (the issue script refuses dates in the past). */
async function signedByHand(
  dir: string,
  fields: { customer: string; plan: string; expires: string },
) {
  const { createPrivateKey, sign } = await import("node:crypto");
  const { readFile: read } = await import("node:fs/promises");
  const payload = {
    v: 1,
    id: "hand1",
    switches: 100,
    subnets: 500,
    features: [],
    issued: "2019-01-01",
    ...fields,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = sign(
    null,
    Buffer.from(`PCS1.${body}`),
    createPrivateKey(await read(path.join(dir, "private.pem"))),
  );
  return `PCS1.${body}.${signature.toString("base64url")}`;
}

async function freshServer() {
  const dir = await mkdtemp(path.join(tmpdir(), "server-"));
  await mkdir(path.join(dir, "data"));
  process.chdir(dir);
  return dir;
}

test("a key from the issue script passes; an edited, foreign or made-up key does not", async () => {
  const owner = await ownerKeys();
  const key = issue(owner.dir, "--customer", "Acme Corp", "--plan", "pro");
  const good = verifyLicenseKey(key, owner.publicPem);
  assert.ok(good.ok);
  assert.equal(good.license.customer, "Acme Corp");
  assert.equal(good.license.switches, 100);
  assert.equal(good.license.subnets, 500);
  const proFeatures = featuresFor(licenseState(good.license, new Date()));
  assert.ok(proFeatures.includes("audit-log") && !proFeatures.includes("ldap"));
  assert.ok(proFeatures.includes("chat-alerts"), "Teams and Slack alerts are part of Pro");

  // A customer edits the details to raise the limit: the signature no longer matches.
  const [prefix, body, signature] = key.split(".");
  const edited = JSON.parse(Buffer.from(body, "base64url").toString());
  edited.switches = 100000;
  const tampered = `${prefix}.${Buffer.from(JSON.stringify(edited)).toString("base64url")}.${signature}`;
  assert.equal(verifyLicenseKey(tampered, owner.publicPem).ok, false);

  // Someone makes their own key pair and signs a key with it.
  const stranger = await ownerKeys();
  assert.equal(
    verifyLicenseKey(
      issue(stranger.dir, "--customer", "Pirate", "--plan", "enterprise"),
      owner.publicPem,
    ).ok,
    false,
  );

  assert.equal(verifyLicenseKey("PCS1.abc.def", owner.publicPem).ok, false);
  assert.equal(verifyLicenseKey(key, "").ok, false, "no public key built in: nothing is accepted");

  const ledger = await readFile(path.join(owner.dir, "issued.csv"), "utf8");
  assert.match(ledger, /Acme Corp,pro,100,500,/);
});

test("enterprise is unlimited and overrides work", async () => {
  const owner = await ownerKeys();
  const ent = verifyLicenseKey(
    issue(owner.dir, "--customer", "Big", "--plan", "enterprise"),
    owner.publicPem,
  );
  assert.ok(ent.ok);
  assert.equal(ent.license.switches, null);
  // Plan features come from the app, so even a key with no extra features gets them.
  const entFeatures = featuresFor(licenseState(ent.license, new Date("2026-01-01")));
  assert.ok(entFeatures.includes("ldap") && entFeatures.includes("roles"));
  const custom = verifyLicenseKey(
    issue(
      owner.dir,
      "--customer",
      "Deal",
      "--plan",
      "pro",
      "--switches",
      "150",
      "--subnets",
      "unlimited",
      "--expires",
      "2030-01-31",
    ),
    owner.publicPem,
  );
  assert.ok(custom.ok);
  assert.equal(custom.license.switches, 150);
  assert.equal(custom.license.subnets, null);
  assert.equal(custom.license.expires, "2030-01-31");
});

test("warning starts 30 days before; after the last day it is expired", async () => {
  const owner = await ownerKeys();
  const v = verifyLicenseKey(
    issue(owner.dir, "--customer", "A", "--plan", "pro", "--expires", "2027-10-25"),
    owner.publicPem,
  );
  assert.ok(v.ok);
  assert.equal(licenseState(v.license, new Date("2027-09-01T12:00:00Z")).state, "active");
  assert.equal(licenseState(v.license, new Date("2027-10-01T12:00:00Z")).state, "expiring");
  assert.equal(
    licenseState(v.license, new Date("2027-10-25T23:00:00Z")).state,
    "expiring",
    "the last day still counts",
  );
  assert.equal(licenseState(v.license, new Date("2027-10-26T00:00:01Z")).state, "expired");
});

test("activating raises the limits; expired or removed goes back to free without deleting anything", async () => {
  const owner = await ownerKeys();
  setPublicKeyForTests(owner.publicPem);
  const dir = await freshServer();
  const switches = await import(`../switches/store.server.ts?${dir}`);

  assert.equal((await currentLimits()).switches, 10);
  const twelve = Array.from({ length: 12 }, (_, i) => `sw${i} 10.1.0.${i}`);
  await assert.rejects(switches.saveSwitches(twelve), /Community edition allows up to 10/);

  await installLicense(
    issue(owner.dir, "--customer", "Acme", "--plan", "pro", "--expires", "2099-01-01"),
  );
  assert.equal((await getLicenseStatus()).state, "active");
  await switches.saveSwitches(twelve);
  assert.equal((await switches.loadSwitches()).length, 12);

  // The license ends: free limits again, but the 12 switches stay and can still be edited, just not grown.
  const later = new Date("2099-01-02T00:00:00Z");
  assert.equal((await getLicenseStatus(later)).state, "expired");
  assert.equal((await currentLimits(later)).switches, 10);

  await removeLicense();
  assert.equal((await getLicenseStatus()).state, "none");
  assert.equal((await switches.loadSwitches()).length, 12);
  await switches.saveSwitches(twelve.slice(0, 11));
  await assert.rejects(
    switches.saveSwitches([...twelve.slice(0, 11), "new 10.9.9.9"]),
    /up to 10 devices/,
  );

  await assert.rejects(
    installLicense(
      await signedByHand(owner.dir, { customer: "Old", plan: "pro", expires: "2020-01-01" }),
    ),
    /expired on 2020-01-01/,
  );
  await assert.rejects(installLicense("PCS1.nope.nope"), /not valid/);
  setPublicKeyForTests("");
});

test("what a new key changes: renewal, upgrade, losing days, downgrade", async () => {
  const { describeChange } = await import("./store.server.ts");
  const base = { v: 1 as const, customer: "Acme", features: [], issued: "2026-10-25" };
  const pro = {
    ...base,
    id: "a1",
    plan: "pro",
    switches: 100,
    subnets: 500,
    expires: "2027-10-25",
  };

  assert.equal(describeChange(pro, null, false).kind, "new");
  assert.equal(describeChange(pro, pro, false).kind, "same");

  const renewal = describeChange({ ...pro, id: "b2", expires: "2029-10-25" }, pro, false);
  assert.equal(renewal.kind, "renewal");
  assert.equal(renewal.daysDiff, 731);
  assert.deepEqual(renewal.warnings, []);

  const upgrade = describeChange(
    { ...pro, id: "c3", plan: "enterprise", switches: null, subnets: null },
    pro,
    false,
  );
  assert.equal(upgrade.kind, "upgrade");
  assert.deepEqual(upgrade.warnings, [], "same end date, more of everything: nothing to confirm");

  const shorter = describeChange({ ...pro, id: "d4", expires: "2027-01-01" }, pro, false);
  assert.match(shorter.warnings.join(" "), /days would be lost/);
  assert.equal(
    describeChange({ ...pro, id: "d4", expires: "2027-01-01" }, pro, true).warnings.length,
    0,
    "no loss once the old one ended",
  );

  const down = describeChange(
    pro,
    { ...pro, id: "e5", plan: "enterprise", switches: null, subnets: null },
    false,
  );
  assert.equal(down.kind, "downgrade");
  assert.ok(down.warnings.some((w) => /Features only in enterprise/.test(w)));
  assert.ok(down.warnings.some((w) => /Switch limit goes down from unlimited to 100/.test(w)));

  assert.match(
    describeChange({ ...pro, id: "f6", customer: "Other Co" }, pro, false).notes[0],
    /Other Co/,
  );
});

test("renew and upgrade commands keep paid days; a shorter key needs confirming", async () => {
  const owner = await ownerKeys();
  setPublicKeyForTests(owner.publicPem);
  await freshServer();
  const run = (...args: string[]) => {
    const out = execFileSync(process.execPath, [script, ...args, "--keys", owner.dir], {
      encoding: "utf8",
    });
    return out.split("\n").find((line) => line.startsWith("PB1."))!;
  };
  const first = run("issue", "--customer", "Acme", "--plan", "pro", "--expires", "2028-06-30");
  await installLicense(first);

  const renewed = verifyLicenseKey(run("renew", first, "--years", "2"), owner.publicPem);
  assert.ok(renewed.ok);
  assert.equal(renewed.license.expires, "2030-06-30", "starts where the current key ends");
  assert.equal(renewed.license.customer, "Acme");

  const upgraded = verifyLicenseKey(run("upgrade", first, "--plan", "enterprise"), owner.publicPem);
  assert.ok(upgraded.ok);
  assert.equal(upgraded.license.plan, "enterprise");
  assert.equal(upgraded.license.expires, "2028-06-30", "upgrade keeps the end date");

  const shorter = run("issue", "--customer", "Acme", "--plan", "pro", "--expires", "2027-12-31");
  await assert.rejects(
    installLicense(shorter, new Date(), false),
    /Please confirm first: .*days would be lost/,
  );
  await installLicense(shorter, new Date(), true);
  assert.equal((await getLicenseStatus()).state !== "none", true);

  const stranger = await ownerKeys();
  assert.throws(
    () =>
      execFileSync(process.execPath, [script, "renew", first, "--keys", stranger.dir], {
        encoding: "utf8",
        stdio: "pipe",
      }),
    /not made with your private key/,
  );
  await removeLicense();
  setPublicKeyForTests("");
});

test("a key locked to one installation works there only; renew keeps the lock; unlocked keys work anywhere", async () => {
  const owner = await ownerKeys();
  setPublicKeyForTests(owner.publicPem);
  const run = (...args: string[]) => {
    const out = execFileSync(process.execPath, [script, ...args, "--keys", owner.dir], {
      encoding: "utf8",
    });
    return { out, key: out.split("\n").find((line) => line.startsWith("PB1."))! };
  };

  // Server A gets its ID on first use and keeps it.
  await freshServer();
  const { installId } = await import("./install.server.ts");
  const here = await installId();
  assert.match(here, /^PBI-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  assert.equal(await installId(), here, "the same ID every time");

  const locked = run(
    "issue",
    "--customer",
    "Acme",
    "--plan",
    "enterprise",
    "--install",
    here.toLowerCase(),
  );
  assert.match(locked.out, new RegExp(`Works only on installation ${here}`));
  await installLicense(locked.key);
  assert.equal((await getLicenseStatus()).state, "active");

  // The same key copied to server B: refused when pasted, and free limits if the file is copied over.
  const serverB = await freshServer();
  const other = await installId();
  assert.notEqual(other, here);
  // Refused without naming either installation: the message is no help to someone with a key that isn't theirs.
  const refused = await installLicense(locked.key).then(
    () => "",
    (err: Error) => err.message,
  );
  assert.match(refused, /for a different installation/);
  assert.doesNotMatch(refused, /P[BC]I-/);
  await writeFile(path.join(serverB, "data", "license.key"), `${locked.key}\n`);
  const copied = await getLicenseStatus();
  assert.equal(copied.state, "invalid");
  assert.equal((await currentLimits()).switches, 10);

  // A key without an installation works anywhere (keys made before this, and test keys).
  const anywhere = run("issue", "--customer", "Acme", "--plan", "pro");
  assert.match(anywhere.out, /Works on ANY installation/);
  await installLicense(anywhere.key);
  assert.equal((await getLicenseStatus()).state, "active");

  // The key never shows the installation ID: it carries a one-way fingerprint ("lock") instead.
  const payloadText = (key: string) => Buffer.from(key.split(".")[1], "base64url").toString("utf8");
  assert.equal(JSON.parse(payloadText(locked.key)).install, undefined);
  assert.doesNotMatch(payloadText(locked.key), new RegExp(here.slice(4)));
  assert.match(JSON.parse(payloadText(locked.key)).lock, /^[\w-]{22}\.[\w-]{43}$/);

  // renew keeps the installation; --install moves it; --install any frees it.
  const { lockMatches } = await import("./install-lock.mjs");
  const lockOf = (key: string) => {
    const checked = verifyLicenseKey(key, owner.publicPem);
    assert.ok(checked.ok);
    return checked.license.lock;
  };
  assert.ok(lockMatches(lockOf(run("renew", locked.key).key)!, here), "renew keeps it");
  const moved = lockOf(run("renew", locked.key, "--install", other).key)!;
  assert.ok(lockMatches(moved, other) && !lockMatches(moved, here), "--install moves it");
  assert.equal(
    lockOf(run("upgrade", anywhere.key, "--plan", "enterprise", "--install", "any").key),
    undefined,
  );
  assert.throws(
    () => run("issue", "--customer", "X", "--plan", "pro", "--install", "nope"),
    /installation ID/,
  );
  // show can't read the ID out of the key, but the owner can check a given one.
  assert.match(run("show", locked.key).out, /one installation only/);
  assert.match(run("show", locked.key, "--install", here).out, /only \(checked\)/);
  assert.match(run("show", locked.key, "--install", other).out, new RegExp(`NOT ${other}`));
  await removeLicense();
  setPublicKeyForTests("");
});

test("installation lock: early keys that name their ID still work; a lock matches its own ID only", async () => {
  const { wrongInstall } = await import("./install.server.ts");
  const { makeLock } = await import("./install-lock.mjs");
  assert.equal(wrongInstall({ install: "PCI-AAAA-BBBB-CCCC" }, "PCI-AAAA-BBBB-CCCC"), null);
  assert.match(
    wrongInstall({ install: "PCI-AAAA-BBBB-CCCC" }, "PCI-DDDD-EEEE-FFFF") ?? "",
    /different installation/,
  );
  assert.equal(wrongInstall({}, "PCI-DDDD-EEEE-FFFF"), null, "no lock: any installation");
  const lock = makeLock("pci-aaaa-bbbb-cccc");
  assert.equal(wrongInstall({ lock }, "PCI-AAAA-BBBB-CCCC"), null, "case doesn't matter");
  assert.notEqual(
    makeLock("PCI-AAAA-BBBB-CCCC"),
    lock,
    "a fresh salt each time, so two keys for one server don't match each other",
  );
  const refused = wrongInstall({ lock }, "PCI-DDDD-EEEE-FFFF") ?? "";
  assert.match(refused, /different installation/);
  assert.doesNotMatch(refused, /P[BC]I-/);
});

test("rename: PCI- installation IDs become PBI- (same installation); PCS1. keys and old locks still work", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "rename-"));
  await mkdir(path.join(dir, "data"), { recursive: true });
  await writeFile(path.join(dir, "data", "install-id"), "PCI-7K3Q-M9XA-2FTD\n");
  const before = process.cwd();
  process.chdir(dir);
  try {
    const { installId } = await import("./install.server.ts");
    assert.equal(await installId(), "PBI-7K3Q-M9XA-2FTD", "same characters, new prefix");
    assert.equal(
      (await readFile(path.join(dir, "data", "install-id"), "utf8")).trim(),
      "PBI-7K3Q-M9XA-2FTD",
      "written back",
    );
  } finally {
    process.chdir(before);
  }

  const { wrongInstall } = await import("./install.server.ts");
  const { lockMatches, makeLock } = await import("./install-lock.mjs");
  // A key that named the old ID outright, and a lock made from either form, match the renamed ID.
  assert.equal(wrongInstall({ install: "PCI-7K3Q-M9XA-2FTD" }, "PBI-7K3Q-M9XA-2FTD"), null);
  assert.ok(lockMatches(makeLock("PCI-7K3Q-M9XA-2FTD"), "PBI-7K3Q-M9XA-2FTD"));
  assert.ok(lockMatches(makeLock("PBI-7K3Q-M9XA-2FTD"), "PCI-7K3Q-M9XA-2FTD"));
  assert.ok(!lockMatches(makeLock("PBI-7K3Q-M9XA-2FTD"), "PBI-2HVN-QX8C-M4TB"));
  // A lock taken over the whole old "PCI-…" text (as made before the rename) still matches.
  const { scryptSync } = await import("node:crypto");
  const salt = "AAAAAAAAAAAAAAAAAAAAAA";
  const old = `${salt}.${scryptSync("portbee-install:PCI-7K3Q-M9XA-2FTD", salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString("base64url")}`;
  assert.ok(lockMatches(old, "PBI-7K3Q-M9XA-2FTD"));
});
