import assert from "node:assert/strict";
import { X509Certificate, createPrivateKey, generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { inspect, readKey } from "./load.mjs";
import { cleanNames, selfSigned, signingRequest } from "./x509.mjs";

test("a self-signed certificate browsers can use: names, server use, its own key", () => {
  const { cert, key } = selfSigned(
    ["PortBee.Corp.Local", "10.0.0.5", "localhost", "10.0.0.5", "::1"],
    30,
  );
  const x = new X509Certificate(cert);
  assert.equal(
    x.subjectAltName,
    "DNS:portbee.corp.local, IP Address:10.0.0.5, DNS:localhost, IP Address:0:0:0:0:0:0:0:1",
  );
  assert.ok(x.verify(x.publicKey), "signed by its own key");
  assert.ok(x.checkPrivateKey(createPrivateKey(key)));
  assert.equal(x.ca, false);
  const days = (Date.parse(x.validTo) - Date.now()) / 86_400_000;
  assert.ok(days > 29 && days < 31);
  const info = inspect(cert, key);
  assert.equal(info.selfSigned, true);
  assert.deepEqual(info.names, ["portbee.corp.local", "10.0.0.5", "localhost", "0:0:0:0:0:0:0:1"]);
});

test("names are checked", () => {
  assert.throws(() => cleanNames([]), /at least one/);
  assert.throws(() => cleanNames(["bad name"]), /not a host name/);
  assert.throws(() => cleanNames(["-x.local"]), /not a host name/);
  assert.deepEqual(cleanNames(["*.corp.local", "A.corp.local", "a.corp.local"]), [
    "*.corp.local",
    "a.corp.local",
  ]);
});

test("a signing request carries the key and names", () => {
  const { csr, key } = signingRequest(["portbee.corp.local", "10.0.0.5"]);
  assert.match(csr, /^-----BEGIN CERTIFICATE REQUEST-----/);
  assert.match(key, /^-----BEGIN PRIVATE KEY-----/);
});

test("keys: encrypted ones need the passphrase; a pair that doesn't match is refused", () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const locked = privateKey
    .export({ type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase: "right" })
    .toString();
  assert.throws(() => readKey(locked), /encrypted: set PORTBEE_TLS_PASSPHRASE/);
  assert.throws(() => readKey(locked, "wrong"), /passphrase is wrong/);
  assert.match(readKey(locked, "right"), /^-----BEGIN PRIVATE KEY-----/);
  assert.throws(() => readKey("not a key"), /can't be read/);

  const one = selfSigned(["a.local"]);
  const two = selfSigned(["b.local"]);
  assert.throws(() => inspect(one.cert, two.key), /don't belong together/);
  assert.throws(() => inspect("nope", one.key), /not PEM/);
});
