#!/usr/bin/env node
/**
 * The HTTPS certificate PortBee serves with, kept in data/tls/. Run from the PortBee folder.
 *
 *   npm run cert                              a self-signed certificate for this server's name and IPs
 *   npm run cert -- --name portbee.corp.local --name 10.0.0.5
 *                                             ... for the names people type to reach it
 *   npm run cert -- --csr --name portbee.corp.local
 *                                             a key and a request (CSR) for your CA or firewall to sign
 *   npm run cert -- --import signed.crt       the signed certificate, with the key from --csr
 *   npm run cert -- --import fw.crt --key fw.key [--passphrase …]
 *   npm run cert -- --import fw.pfx --passphrase …
 *                                             a certificate and key made elsewhere (a firewall, a CA)
 *   npm run cert -- --show                    what is set up now
 *
 * Restart PortBee afterwards. Add --force to replace a certificate that is already there.
 */
import "./legacy-env.mjs";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import path from "node:path";
import { checkDataOwner } from "./data-owner.mjs";
import { certPath, inspect, keyPath, readKey, tlsDir } from "./tls/load.mjs";
import { selfSigned, signingRequest } from "./tls/x509.mjs";

// With sudo, the certificate and key would belong to root, and PortBee couldn't read them.
checkDataOwner({ what: "npm run cert" });

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const values = (name) =>
  args.flatMap((arg, i) => (arg === `--${name}` && args[i + 1] ? args[i + 1].split(",") : []));
const value = (name) => values(name)[0];

const requestKey = () => path.join(tlsDir(), "request-key.pem");
const requestCsr = () => path.join(tlsDir(), "request.csr");

function fail(message) {
  console.error(`\n  ${message}\n`);
  process.exit(1);
}

/** This server's own names: its host name, localhost, and every address it has on the network. */
function defaultNames() {
  const ips = Object.values(networkInterfaces())
    .flat()
    .filter((item) => item && !item.internal && (item.family === "IPv4" || item.family === 4))
    .map((item) => item.address);
  return [hostname(), "localhost", ...ips, "127.0.0.1"];
}

function save(file, text, secret = false) {
  mkdirSync(tlsDir(), { recursive: true });
  const temp = `${file}.tmp`;
  writeFileSync(temp, text, { mode: secret ? 0o600 : 0o644 });
  renameSync(temp, file);
  if (secret) chmodSync(file, 0o600);
}

function guard() {
  if (existsSync(certPath()) && !flag("force")) {
    fail(`A certificate is already set up (${certPath()}). Add --force to replace it.`);
  }
}

function describe(info) {
  return [
    `  For:      ${info.names.join(", ") || info.subject}`,
    `  Issued by ${info.selfSigned ? "itself (self-signed)" : info.issuer}`,
    `  Valid to  ${info.until.toISOString().slice(0, 10)} (${info.days} days)`,
  ].join("\n");
}

function installed(info) {
  console.log(
    `\n  HTTPS certificate saved in ${tlsDir()}\n${describe(info)}\n\n  Restart PortBee to use it: it then answers on https:// (port 8443 unless PORT is set).\n`,
  );
}

// ---- --show -----------------------------------------------------------------------------------
if (flag("show")) {
  if (!existsSync(certPath()) || !existsSync(keyPath())) {
    console.log(
      `\n  No certificate in ${tlsDir()}: PortBee serves plain HTTP.${existsSync(requestCsr()) ? `\n  A signing request is waiting: ${requestCsr()}` : ""}\n`,
    );
    process.exit(0);
  }
  try {
    console.log(
      `\n${describe(inspect(readFileSync(certPath(), "utf8"), readKey(readFileSync(keyPath(), "utf8"), process.env.PORTBEE_TLS_PASSPHRASE)))}\n`,
    );
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
  process.exit(0);
}

// ---- --import ---------------------------------------------------------------------------------
if (flag("import")) {
  guard();
  const file = value("import");
  if (!file || !existsSync(file))
    fail(`No such file: ${file ?? "(give the certificate file after --import)"}`);
  const passphrase = value("passphrase") ?? process.env.PORTBEE_TLS_PASSPHRASE;
  let certText;
  let keyText;
  if (/\.(pfx|p12)$/i.test(file)) {
    // A PKCS#12 bundle (what Windows and many firewalls export). Node can't unpack these; openssl can.
    const run = (extra) =>
      // The passphrase goes through the environment, not the command line, so other users can't see it.
      execFileSync(
        "openssl",
        ["pkcs12", "-in", file, "-nodes", "-passin", "env:PORTBEE_PFX_PASS", ...extra],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          env: { ...process.env, PORTBEE_PFX_PASS: passphrase ?? "" },
        },
      );
    try {
      certText = run(["-nokeys", "-clcerts"]) + run(["-nokeys", "-cacerts"]);
      keyText = run(["-nocerts"]);
    } catch (err) {
      const missing = err && typeof err === "object" && "code" in err && err.code === "ENOENT";
      fail(
        missing
          ? `Unpacking a .pfx/.p12 needs openssl, which is not installed here. Unpack it on any computer that has it:\n    openssl pkcs12 -in ${path.basename(file)} -nokeys -out cert.pem\n    openssl pkcs12 -in ${path.basename(file)} -nocerts -nodes -out key.pem\n  then: npm run cert -- --import cert.pem --key key.pem`
          : `Could not unpack ${file}: the passphrase is wrong or the file is damaged. Give it with --passphrase.`,
      );
    }
  } else {
    certText = readFileSync(file, "utf8");
    const keyFile = value("key") ?? (existsSync(requestKey()) ? requestKey() : null);
    if (!keyFile)
      fail("Give the key with --key <file> (or run --csr first, so the key is already here).");
    keyText = readFileSync(keyFile, "utf8");
  }
  try {
    const key = readKey(keyText, passphrase);
    // Only the certificate blocks: some exports put text around them.
    const blocks = certText.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
    if (!blocks)
      fail("No certificate found in that file (looking for -----BEGIN CERTIFICATE-----).");
    const cert = `${blocks.join("\n")}\n`;
    const info = inspect(cert, key);
    if (info.days < 0)
      fail(`That certificate expired on ${info.until.toISOString().slice(0, 10)}.`);
    save(keyPath(), key, true);
    save(certPath(), cert);
    installed(info);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
  process.exit(0);
}

// ---- --csr ------------------------------------------------------------------------------------
const names = values("name");
if (flag("csr")) {
  if (!names.length)
    fail(
      "Give the names people will type to reach PortBee: --name portbee.corp.local --name 10.0.0.5",
    );
  try {
    const { key, csr } = signingRequest(names);
    save(requestKey(), key, true);
    save(requestCsr(), csr);
    console.log(`\n  Signing request saved: ${requestCsr()}
  Give it to your CA or firewall to sign (it asks for a web server / TLS server certificate).
  Then: npm run cert -- --import <the signed certificate file>
  The key stays here (${requestKey()}) and is used by that import.\n`);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
  process.exit(0);
}

// ---- self-signed (the default) ----------------------------------------------------------------
guard();
try {
  const days = Number(value("days") ?? 825);
  if (!Number.isInteger(days) || days < 1 || days > 3650) fail("--days must be 1 to 3650.");
  const { key, cert } = selfSigned(names.length ? names : defaultNames(), days);
  save(keyPath(), key, true);
  save(certPath(), cert);
  installed(inspect(cert, key));
  console.log(`  Browsers will warn that it is not trusted until the certificate is trusted on each computer
  (import ${certPath()} into "Trusted Root Certification Authorities", or push it with group policy).
  The traffic is encrypted either way.\n`);
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}
