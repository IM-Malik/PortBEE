/**
 * Finds the HTTPS certificate PortBee serves with, and checks it before the server starts.
 *
 * Where it looks, first match wins:
 *   PORTBEE_TLS_CERT and PORTBEE_TLS_KEY   paths to PEM files (PORTBEE_TLS_PASSPHRASE for an encrypted key)
 *   data/tls/cert.pem and data/tls/key.pem      put there by `npm run cert`, or copied there by hand
 * With neither, PortBee serves plain HTTP as before.
 */
import { X509Certificate, createPrivateKey } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export const tlsDir = () => path.resolve("data", "tls");
export const certPath = () => path.join(tlsDir(), "cert.pem");
export const keyPath = () => path.join(tlsDir(), "key.pem");

/** The key as unencrypted PEM. Throws a plain message when it is encrypted and no or the wrong passphrase is given. */
/** @param {string} text @param {string | null | undefined} [passphrase] @returns {string} */
export function readKey(text, passphrase) {
  // Encrypted keys say so in their header ("ENCRYPTED PRIVATE KEY", or "Proc-Type: 4,ENCRYPTED").
  if (!passphrase && /ENCRYPTED/.test(text)) {
    throw new Error(
      "The key is encrypted: set PORTBEE_TLS_PASSPHRASE, or import it with --passphrase.",
    );
  }
  try {
    return createPrivateKey({ key: text, format: "pem", ...(passphrase ? { passphrase } : {}) })
      .export({ type: "pkcs8", format: "pem" })
      .toString();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // With the wrong passphrase OpenSSL usually says "bad decrypt", but now and then (about 1 in
    // 256) the garbage passes that check and fails later as "unsupported": for an encrypted key
    // with a passphrase given, either means the passphrase is wrong.
    if (/passphrase|decrypt|bad decrypt/i.test(message) || (passphrase && /ENCRYPTED/.test(text))) {
      throw new Error(
        passphrase
          ? "The key's passphrase is wrong."
          : "The key is encrypted: set PORTBEE_TLS_PASSPHRASE, or import it with --passphrase.",
        { cause: err },
      );
    }
    throw new Error(`The key file can't be read as a PEM private key (${message}).`, {
      cause: err,
    });
  }
}

/** Checks a certificate (the first in the file; the rest is the chain) against its key. */
/** @param {string} certText @param {string} keyText */
export function inspect(certText, keyText) {
  if (!certText.includes("-----BEGIN CERTIFICATE-----"))
    throw new Error(
      "The certificate file is not PEM (it should start with -----BEGIN CERTIFICATE-----).",
    );
  const cert = new X509Certificate(certText);
  if (!cert.checkPrivateKey(createPrivateKey(keyText)))
    throw new Error("The certificate and the key don't belong together.");
  const until = new Date(cert.validTo);
  const days = Math.floor((until.getTime() - Date.now()) / 86_400_000);
  return {
    names: (cert.subjectAltName ?? "")
      .split(", ")
      .filter(Boolean)
      .map((item) => item.replace(/^(DNS|IP Address):/, "")),
    subject: cert.subject.replace(/\n/g, ", "),
    issuer: cert.issuer.replace(/\n/g, ", "),
    selfSigned: cert.subject === cert.issuer && cert.verify(cert.publicKey),
    until,
    days,
    from: new Date(cert.validFrom),
  };
}

/** The certificate to serve, or null for plain HTTP. Throws with a plain message when one is set up but unusable. */
export function loadTls() {
  const certFile = process.env.PORTBEE_TLS_CERT || (existsSync(certPath()) ? certPath() : null);
  const keyFile = process.env.PORTBEE_TLS_KEY || (existsSync(keyPath()) ? keyPath() : null);
  if (!certFile && !keyFile) return null;
  if (!certFile || !keyFile) {
    throw new Error(
      `HTTPS needs both a certificate and a key. Found only ${certFile ? `the certificate (${certFile})` : `the key (${keyFile})`}.`,
    );
  }
  const cert = readFileSync(certFile, "utf8");
  const key = readKey(readFileSync(keyFile, "utf8"), process.env.PORTBEE_TLS_PASSPHRASE);
  return { cert, key, certFile, info: inspect(cert, key) };
}
