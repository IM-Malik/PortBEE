#!/usr/bin/env node
/**
 * PortBee license tool, for the owner only. See scripts/license/README.md.
 *
 *   npm run license -- keys                                   make your key pair (once, ever)
 *   npm run license -- issue --customer "Acme Corp" --plan pro  make a license key for a customer
 *   npm run license -- show <key>                             read what a key says
 *   npm run license -- developer --install PBI-…              a key for your own test server
 *
 * Your private key lives OUTSIDE this project (default ~/portbee-license). Never commit it.
 */
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  verify,
} from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lockMatches, makeLock } from "../../src/lib/license/install-lock.mjs";

// The plans. Limits are written into each key, so a key keeps what it was sold with. null means unlimited.
// Which features each plan includes lives in the app (src/lib/edition.ts, PLAN_FEATURES), so customers
// get new features of their plan when they update. "features" here is only for one-off extras.
const PLANS = {
  pro: { switches: 100, subnets: 500, features: [] },
  enterprise: { switches: null, subnets: null, features: [] },
};

const PREFIX = "PB1";
/** Keys from before the rename start with PCS1. and are read too (renew, upgrade, show). */
const PREFIXES = ["PB1", "PCS1"];
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const publicKeyFile = path.join(projectRoot, "src", "lib", "license", "public-key.ts");

const [command, ...rest] = process.argv.slice(2);
const options = parseOptions(rest);
// Keys made before the rename live in ~/portbee-license: keep using them there. A new pair in a
// new folder would make every key already sold stop working.
const defaultKeyDir = (() => {
  const next = path.join(os.homedir(), "portbee-license");
  const old = path.join(os.homedir(), "portbee-license");
  return !existsSync(next) && existsSync(old) ? old : next;
})();
const keyDir = path.resolve(expandHome(options.keys ?? defaultKeyDir));
const privatePath = path.join(keyDir, "private.pem");
const publicPath = path.join(keyDir, "public.pem");

try {
  if (command === "keys") makeKeys();
  else if (command === "issue") issue();
  else if (command === "renew") renew();
  else if (command === "upgrade") upgrade();
  else if (command === "show") show(options._[0]);
  else if (command === "developer") developer();
  else usage();
} catch (err) {
  console.error(`\n  ${err instanceof Error ? err.message : err}\n`);
  process.exit(1);
}

function makeKeys() {
  if (existsSync(privatePath)) {
    // Never overwrite: a new pair would make every key already sold stop working.
    console.log(`\n  A key pair already exists in ${keyDir}. Nothing was changed.`);
    writePublicKeyIntoProject(readFileSync(publicPath, "utf8"));
    return;
  }
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  mkdirSync(keyDir, { recursive: true, mode: 0o700 });
  writeFileSync(privatePath, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  writeFileSync(publicPath, publicPem);
  writePublicKeyIntoProject(publicPem);
  console.log(`
  Key pair created in ${keyDir}
    private.pem  SECRET. Anyone who has it can make license keys. Back it up now
                 (encrypted USB + password manager). If you lose it, you cannot renew
                 or issue keys that existing installs accept.
    public.pem   Safe to share. Already written into src/lib/license/public-key.ts.

  Rebuild / restart PortBee so it uses the new public key.
`);
}

function writePublicKeyIntoProject(publicPem) {
  const body = `/**
 * The public half of the owner's license key pair. It can only check license keys, never make them.
 *
 * Filled in by:  npm run license -- keys
 * While this is empty, no license key can be activated and the free limits apply.
 */
export const LICENSE_PUBLIC_KEY = \`${publicPem.trim()}\`;
`;
  writeFileSync(publicKeyFile, body);
  console.log(
    `  Public key written to ${path.relative(process.cwd(), publicKeyFile) || publicKeyFile}`,
  );
}

/**
 * A developer key for your own test server: Enterprise, locked to that installation, and accepted
 * there even on builds that aren't official releases (built from the source). Useless anywhere else.
 *   npm run license -- developer --install PBI-XXXX-XXXX-XXXX [--months 12]
 */
function developer() {
  if (options.install === undefined || String(options.install).trim().toLowerCase() === "any") {
    throw new Error(
      "A developer key must be locked to one installation: --install PBI-XXXX-XXXX-XXXX (from your test server's License page).",
    );
  }
  const plan = planOf("enterprise");
  issueKey({
    customer: String(options.customer ?? "Developer (test server)"),
    planId: "enterprise",
    expires: options.expires ? String(options.expires) : addMonths(new Date(), monthsOption(12)),
    switches: plan.switches,
    subnets: plan.subnets,
    lock: lockOption(null),
    dev: true,
    note: "developer key",
  });
}

function issue() {
  const customer = String(options.customer ?? "").trim();
  if (!customer) throw new Error('Give the customer name: --customer "Acme Corp"');
  const planId = String(options.plan ?? "").toLowerCase();
  const plan = planOf(planId);
  issueKey({
    customer,
    planId,
    expires: options.expires ? String(options.expires) : addMonths(new Date(), monthsOption(12)),
    switches: options.switches !== undefined ? limitOption(options.switches) : plan.switches,
    subnets: options.subnets !== undefined ? limitOption(options.subnets) : plan.subnets,
    lock: lockOption(null),
    note: "new",
  });
}

/**
 * The customer bought more time. The new key starts where the current one ends (or today if it
 * already ended), so renewing early never loses paid days.
 *   npm run license -- renew <current key> [--years 2 | --months 24] [--plan enterprise]
 */
function renew() {
  const current = readGenuine(options._[0]);
  const planId = String(options.plan ?? current.plan).toLowerCase();
  const plan = planOf(planId);
  const start = laterOf(day(new Date()), current.expires);
  issueKey({
    customer: String(options.customer ?? current.customer),
    planId,
    expires: options.expires
      ? String(options.expires)
      : addMonths(new Date(`${start}T00:00:00Z`), monthsOption(12)),
    // Keep what they had, or the plan's current limits if those are higher now.
    switches:
      options.switches !== undefined
        ? limitOption(options.switches)
        : higher(current.switches, plan.switches),
    subnets:
      options.subnets !== undefined
        ? limitOption(options.subnets)
        : higher(current.subnets, plan.subnets),
    lock: lockOption(current),
    note: `renewal of ${current.id} (was until ${current.expires})`,
  });
}

/**
 * The customer moves to a bigger plan. The end date stays the same (add --months to extend too).
 *   npm run license -- upgrade <current key> --plan enterprise [--months 12]
 */
function upgrade() {
  const current = readGenuine(options._[0]);
  const planId = String(options.plan ?? "").toLowerCase();
  if (!planId) throw new Error("Say which plan: --plan enterprise");
  const plan = planOf(planId);
  if (planId === current.plan)
    throw new Error(`That key is already ${planId}. To add time, use renew.`);
  const end =
    options.months || options.years
      ? addMonths(
          new Date(`${laterOf(day(new Date()), current.expires)}T00:00:00Z`),
          monthsOption(0),
        )
      : current.expires;
  if (Date.parse(end) < Date.parse(day(new Date())))
    throw new Error(
      `That key ended on ${current.expires}. Use renew with --plan ${planId} instead.`,
    );
  issueKey({
    customer: String(options.customer ?? current.customer),
    planId,
    expires: options.expires ? String(options.expires) : end,
    switches:
      options.switches !== undefined
        ? limitOption(options.switches)
        : higher(current.switches, plan.switches),
    subnets:
      options.subnets !== undefined
        ? limitOption(options.subnets)
        : higher(current.subnets, plan.subnets),
    lock: lockOption(current),
    note: `upgrade of ${current.id} from ${current.plan}`,
  });
}

function planOf(planId) {
  const plan = PLANS[planId];
  if (!plan) throw new Error(`Plan must be one of: ${Object.keys(PLANS).join(", ")}`);
  return plan;
}

/** --years or --months, else the fallback. */
function monthsOption(fallback) {
  if (options.years !== undefined) {
    const years = Number(options.years);
    if (!Number.isInteger(years) || years < 1)
      throw new Error("--years must be a whole number, 1 or more");
    return years * 12;
  }
  return options.months !== undefined ? Number(options.months) : fallback;
}

/** null = unlimited, which is always the higher. */
function higher(a, b) {
  if (a === null || b === null) return null;
  return Math.max(a, b);
}

function laterOf(a, b) {
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

/** Reads a key the customer sends back, and refuses one you did not make. */
function readGenuine(key) {
  if (!key)
    throw new Error("Paste the customer's current key after the command (it starts with PB1.).");
  const parts = String(key).trim().split(".");
  if (parts.length !== 3 || !PREFIXES.includes(parts[0]))
    throw new Error("That is not a PortBee license key.");
  if (!existsSync(publicPath)) throw new Error(`No public.pem in ${keyDir}.`);
  const ok = verify(
    null,
    Buffer.from(`${parts[0]}.${parts[1]}`),
    createPublicKey(readFileSync(publicPath)),
    Buffer.from(parts[2], "base64url"),
  );
  if (!ok)
    throw new Error(
      "That key was not made with your private key (or was changed). Not renewing it.",
    );
  return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
}

/**
 * The installation a key is locked to: --install <ID> (shown on the License page of the customer's
 * PortBee), "--install any" for a key that works on every installation, or else the current key's
 * (on renew and upgrade). The key carries a one-way fingerprint of the ID, never the ID itself
 * (see src/lib/license/install-lock.mjs); issued.csv, on your computer only, keeps the ID.
 * @returns {{ lock: string, label: string } | null}
 */
function lockOption(current) {
  if (options.install === undefined) {
    if (current?.lock)
      return { lock: current.lock, label: `same installation as key ${current.id}` };
    // An early key that named its installation outright: the new key hides it.
    if (current?.install) return { lock: makeLock(current.install), label: current.install };
    return null;
  }
  const value = String(options.install).trim().toUpperCase().replace(/\s+/g, "");
  if (value === "ANY") return null;
  if (!/^(PBI|PCI)-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(value)) {
    throw new Error(
      '--install must be the installation ID from the customer\'s License page, like PBI-7K3Q-M9XA-2FTD (or "any").',
    );
  }
  const id = `PBI-${value.slice(4)}`;
  return { lock: makeLock(id), label: id };
}

function issueKey({ customer, planId, expires, switches, subnets, lock, note, dev = false }) {
  if (!existsSync(privatePath))
    throw new Error(
      `No private key in ${keyDir}. Run "npm run license -- keys" first, or pass --keys <folder>.`,
    );
  const plan = planOf(planId);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expires) || Number.isNaN(Date.parse(expires)))
    throw new Error("--expires must look like 2027-10-25");
  if (Date.parse(expires) < Date.parse(day(new Date())))
    throw new Error(`That would end in the past (${expires}).`);
  const issued = new Date();

  const payload = {
    v: 1,
    id: randomBytes(4).toString("hex"),
    customer,
    plan: planId,
    switches,
    subnets,
    features: plan.features,
    issued: day(issued),
    expires,
    ...(lock ? { lock: lock.lock } : {}),
    ...(dev ? { dev: true } : {}),
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = sign(
    null,
    Buffer.from(`${PREFIX}.${body}`),
    createPrivateKey(readFileSync(privatePath)),
  );
  const key = `${PREFIX}.${body}.${signature.toString("base64url")}`;

  // Check it the same way PortBee will, before handing it out.
  if (
    !verify(
      null,
      Buffer.from(`${PREFIX}.${body}`),
      createPublicKey(readFileSync(publicPath)),
      signature,
    )
  ) {
    throw new Error(
      "The new key did not pass its own check. private.pem and public.pem do not match.",
    );
  }

  const ledger = path.join(keyDir, "issued.csv");
  if (!existsSync(ledger))
    writeFileSync(ledger, "issued,id,customer,plan,switches,subnets,expires,note\n");
  appendFileSync(
    ledger,
    [
      payload.issued,
      payload.id,
      csv(customer),
      planId,
      payload.switches ?? "unlimited",
      payload.subnets ?? "unlimited",
      expires,
      csv(`${note}${lock ? `; install ${lock.label}` : "; any installation"}`),
    ].join(",") + "\n",
  );

  console.log(`
  ${customer} · ${planId} · ${describe(payload)} · valid until ${expires} · id ${payload.id}
  ${note === "new" ? "New license" : note[0].toUpperCase() + note.slice(1)}${dev ? "\n  Developer key: also works on builds that aren't official releases, on that installation only" : ""}
  ${lock ? `Works only on ${lock.label.startsWith("same ") ? `the ${lock.label}` : `installation ${lock.label}`}` : "Works on ANY installation (add --install <ID> to lock it to one)"}
  Recorded in ${ledger}

${key}
`);
}

/** Which installation a key works on. With --install <ID>, says whether it is that one. */
function forText(payload) {
  const lock = payload.lock ?? (payload.install ? makeLock(payload.install) : null);
  if (!lock) return "any installation";
  if (options.install === undefined)
    return payload.install
      ? `installation ${payload.install} only`
      : "one installation only (add --install <ID> to check which)";
  const id = String(options.install).trim().toUpperCase();
  return lockMatches(lock, id)
    ? `installation ${id} only (checked)`
    : `another installation, NOT ${id}`;
}

function show(key) {
  if (!key) throw new Error("Paste the key after show:  npm run license -- show PB1....");
  const parts = key.trim().split(".");
  if (parts.length !== 3 || !PREFIXES.includes(parts[0]))
    throw new Error("That is not a PortBee license key.");
  const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  let signed = "not checked (no public.pem found)";
  if (existsSync(publicPath)) {
    const ok = verify(
      null,
      Buffer.from(`${parts[0]}.${parts[1]}`),
      createPublicKey(readFileSync(publicPath)),
      Buffer.from(parts[2], "base64url"),
    );
    signed = ok
      ? "yes, made with your private key"
      : "NO, this key was not made by you or was changed";
  }
  console.log(`
  Customer  ${payload.customer}
  Plan      ${payload.plan} (${describe(payload)})
  Issued    ${payload.issued}
  Expires   ${payload.expires}
  For       ${forText(payload)}${payload.dev ? "\n  Developer key (works on unofficial builds there too)" : ""}
  Id        ${payload.id}
  Genuine   ${signed}
`);
}

function usage() {
  console.log(`
  PortBee license tool (owner only)

    npm run license -- keys
        Make your key pair once. Private key goes to ~/portbee-license (or --keys <folder>).

    npm run license -- issue --customer "Acme Corp" --plan pro|enterprise --install PBI-XXXX-XXXX-XXXX
        --install: the installation ID from the customer's License page. The key then works only
                   there. Leave it out (or "--install any") for a key that works everywhere.
        Options: --months 12 (default) or --expires 2027-10-25
                 --switches N / --subnets N to override the plan ("unlimited" allowed)
                 --keys <folder> if your keys are not in ~/portbee-license

    npm run license -- renew <current key> [--years 2 | --months 24]
        More time. Starts where the current key ends, so renewing early loses no days.
        Keeps the key's installation; --install <ID> moves it (a new server), --install any frees it.

    npm run license -- upgrade <current key> --plan enterprise [--months 12]
        Bigger plan, same end date (or add time with --months / --years).

    npm run license -- show <key> [--install PBI-…]
        Show what a key says and whether you made it (and, with --install, whether it is for that server).

    npm run license -- developer --install PBI-XXXX-XXXX-XXXX [--months 12]
        A developer key for your own test server: Enterprise, locked to it, and accepted there even
        on builds made from the source (not official releases). To extend it, run this again.
`);
}

function describe(payload) {
  const n = (value, word) => (value === null ? `unlimited ${word}` : `${value} ${word}`);
  return `${n(payload.switches, "devices")}, ${n(payload.subnets, "subnets")}`;
}

function limitOption(value) {
  if (String(value).toLowerCase() === "unlimited") return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`Not a valid limit: ${value}`);
  return n;
}

function addMonths(date, months) {
  if (!Number.isInteger(months) || months < 0) throw new Error("--months must be a whole number");
  const next = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, date.getUTCDate()),
  );
  return day(next);
}

function day(date) {
  return date.toISOString().slice(0, 10);
}

function csv(value) {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function expandHome(p) {
  return p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p;
}

function parseOptions(args) {
  const out = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("--")) {
      const [name, inline] = arg.slice(2).split("=", 2);
      out[name] = inline ?? args[++i];
    } else out._.push(arg);
  }
  return out;
}
