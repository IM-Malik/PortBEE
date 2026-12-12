import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const dir = await mkdtemp(path.join(tmpdir(), "https-"));
process.chdir(dir);
delete process.env.NITRO_SSL_CERT;
delete process.env.PORTBEE_TLS_CERT;
const tls = await import("./https.server.ts");

const openssl = (args: string[], input?: string) =>
  execFileSync("openssl", args, { cwd: dir, input, stdio: ["pipe", "pipe", "pipe"] }).toString();
const hasOpenssl = (() => {
  try {
    openssl(["version"]);
    return true;
  } catch {
    return false;
  }
})();

/** A two-level CA, as GoDaddy has: root → intermediate → server certificate. */
function makeCa() {
  openssl([
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    "root.key",
    "-out",
    "root.crt",
    "-days",
    "30",
    "-subj",
    "/CN=Test Root",
  ]);
  openssl([
    "req",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    "inter.key",
    "-out",
    "inter.csr",
    "-subj",
    "/CN=Test Intermediate",
  ]);
  put("ca.ext", "basicConstraints=critical,CA:true\nkeyUsage=critical,keyCertSign,cRLSign\n");
  openssl([
    "x509",
    "-req",
    "-in",
    "inter.csr",
    "-CA",
    "root.crt",
    "-CAkey",
    "root.key",
    "-CAcreateserial",
    "-out",
    "inter.crt",
    "-days",
    "30",
    "-extfile",
    "ca.ext",
  ]);
}
function put(name: string, text: string) {
  execFileSync("sh", ["-c", `cat > ${name}`], { cwd: dir, input: text });
}
function sign(csr: string) {
  put("server.csr", csr);
  put("server.ext", "subjectAltName=DNS:portbee.example.com,IP:10.0.0.5\n");
  openssl([
    "x509",
    "-req",
    "-in",
    "server.csr",
    "-CA",
    "inter.crt",
    "-CAkey",
    "inter.key",
    "-CAcreateserial",
    "-out",
    "server.crt",
    "-days",
    "20",
    "-extfile",
    "server.ext",
  ]);
  return execFileSync("cat", ["server.crt"], { cwd: dir }).toString();
}

test("nothing installed: plain HTTP, names suggested", async () => {
  const status = await tls.httpsStatus();
  assert.equal(status.serving, false);
  assert.equal(status.installed, null);
  assert.equal(status.restartNeeded, false);
  assert.ok(status.suggested.length >= 1);
});

test("self-signed: installed, key private, restart needed from HTTP", async () => {
  const cert = await tls.makeSelfSigned(["10.0.0.5", "portbee.lan"], 90);
  assert.deepEqual(cert.names, ["10.0.0.5", "portbee.lan"]);
  assert.equal(cert.selfSigned, true);
  assert.ok(cert.days >= 89 && cert.days <= 90);
  if (process.platform !== "win32")
    assert.equal((await stat(path.join(dir, "data/tls/key.pem"))).mode & 0o777, 0o600);
  const status = await tls.httpsStatus();
  assert.equal(status.installed?.fingerprint, cert.fingerprint);
  assert.equal(status.restartNeeded, true);
  assert.equal(status.inUse, false);
  // Once served, it is the one in use.
  process.env.NITRO_SSL_CERT = await readFile(path.join(dir, "data/tls/cert.pem"), "utf8");
  const serving = await tls.httpsStatus();
  assert.equal(serving.inUse, true);
  assert.equal(serving.restartNeeded, false);
  delete process.env.NITRO_SSL_CERT;
});

test("bad names and days are refused", async () => {
  await assert.rejects(tls.makeSelfSigned(["not a host"], 90), /not a host name/);
  await assert.rejects(tls.makeSelfSigned(["a.lan"], 0), /1 to 3650/);
});

test(
  "request, then the CA's certificate and bundle in any order",
  { skip: !hasOpenssl && "no openssl" },
  async () => {
    const before = await readFile(path.join(dir, "data/tls/cert.pem"), "utf8");
    const made = await tls.makeRequest(["portbee.example.com", "10.0.0.5"]);
    assert.match(made.csr, /BEGIN CERTIFICATE REQUEST/);
    openssl(["req", "-noout", "-verify", "-in", "data/tls/request.csr"]); // throws if the signature is bad
    assert.deepEqual((await tls.httpsStatus()).request?.names, ["portbee.example.com", "10.0.0.5"]);
    // Making a request leaves the certificate in use alone.
    assert.equal(await readFile(path.join(dir, "data/tls/cert.pem"), "utf8"), before);

    makeCa();
    const server = sign(made.csr);
    const inter = await readFile(path.join(dir, "inter.crt"), "utf8");
    const root = await readFile(path.join(dir, "root.crt"), "utf8");
    // A certificate from somewhere else is refused, keeping the request.
    await assert.rejects(tls.importCert({ cert: inter }), /wasn't issued for the request/);
    // Bundle first, server certificate second: put right.
    const cert = await tls.importCert({ cert: `${inter}\n${root}`, chain: server });
    assert.equal(cert.selfSigned, false);
    assert.equal(cert.chain, 3);
    assert.match(cert.issuer, /Test Intermediate/);
    const file = await readFile(path.join(dir, "data/tls/cert.pem"), "utf8");
    assert.equal(new X509Certificate(file).subject.includes("portbee.example.com"), true);
    // The request is used up.
    assert.equal(existsSync(path.join(dir, "data/tls/request-key.pem")), false);
    assert.equal((await tls.httpsStatus()).request, null);
    // openssl agrees the served chain verifies against the root.
    await writeFile(path.join(dir, "served.pem"), file);
    assert.match(
      openssl(["verify", "-CAfile", "root.crt", "-untrusted", "served.pem", "served.pem"]),
      /OK/,
    );
  },
);

test(
  "certificate without a request needs its key; mismatches are refused",
  { skip: !hasOpenssl && "no openssl" },
  async () => {
    openssl([
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      "other.key",
      "-out",
      "other.crt",
      "-days",
      "10",
      "-subj",
      "/CN=other.lan",
      "-addext",
      "subjectAltName=DNS:other.lan",
    ]);
    const otherCert = await readFile(path.join(dir, "other.crt"), "utf8");
    await assert.rejects(tls.importCert({ cert: otherCert }), /Add the private key/);
    await assert.rejects(tls.importCert({ cert: "hello" }), /No certificate in the file/);
    const wrong = (await import("../../../scripts/tls/x509.mjs")).selfSigned(["x.lan"], 5).key;
    await assert.rejects(tls.importCert({ cert: otherCert, key: wrong }), /don't belong together/);
    // An encrypted key: the passphrase is needed and checked.
    openssl([
      "pkey",
      "-in",
      "other.key",
      "-aes256",
      "-passout",
      "pass:s3cret",
      "-out",
      "other-enc.key",
    ]);
    const encrypted = await readFile(path.join(dir, "other-enc.key"), "utf8");
    await assert.rejects(tls.importCert({ cert: otherCert, key: encrypted }), /encrypted/);
    await assert.rejects(
      tls.importCert({ cert: otherCert, key: encrypted, passphrase: "nope" }),
      /passphrase is wrong/,
    );
    const cert = await tls.importCert({ cert: otherCert, key: encrypted, passphrase: "s3cret" });
    assert.deepEqual(cert.names, ["other.lan"]);
    // Stored decrypted, so the server can start without the passphrase.
    assert.doesNotMatch(await readFile(path.join(dir, "data/tls/key.pem"), "utf8"), /ENCRYPTED/);
  },
);

test(
  ".pfx bundle installs certificate, key and chain",
  { skip: !hasOpenssl && "no openssl" },
  async () => {
    openssl([
      "pkcs12",
      "-export",
      "-in",
      "other.crt",
      "-inkey",
      "other.key",
      "-certfile",
      "inter.crt",
      "-out",
      "bundle.pfx",
      "-passout",
      "pass:pfx-pass",
    ]);
    const pfx = await readFile(path.join(dir, "bundle.pfx"));
    await assert.rejects(tls.importPfx(pfx, "wrong"), /password is wrong/);
    const cert = await tls.importPfx(pfx, "pfx-pass");
    assert.deepEqual(cert.names, ["other.lan"]);
    assert.equal(cert.chain, 2);
    assert.equal(existsSync(path.join(dir, "data/tls", `.import-${process.pid}.pfx`)), false);
  },
);

test("remove", async () => {
  await tls.removeCert();
  const status = await tls.httpsStatus();
  assert.equal(status.installed, null);
  assert.equal(existsSync(path.join(dir, "data/tls/cert.pem")), false);
});
