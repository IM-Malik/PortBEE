import { X509Certificate } from "node:crypto";
import { isIP } from "node:net";
import tls from "node:tls";
import type { CertDetails, PublicKeyInfo } from "./types.ts";

/** Thrown when the input holds a private key. Nothing is kept. */
export class PrivateKeyRefused extends Error {
  constructor() {
    super(
      "This file contains a private key, so PortBee refused it and saved nothing. Upload only the certificate (.crt, .cer or .pem without the key). To check that your key matches, use “Check a private key”, which works in your browser only.",
    );
  }
}

const PRIVATE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const PEM_CERT = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;

function isoDate(text: string): { date: string; at: string } {
  const time = Date.parse(text);
  if (Number.isNaN(time)) throw new Error(`Could not read the certificate's date "${text}".`);
  const at = new Date(time).toISOString();
  return { date: at.slice(0, 10), at };
}

/** "CN=x\nO=y" -> the value of one part. */
function part(dn: string, key: string): string {
  for (const line of dn.split("\n")) {
    const [name, ...rest] = line.split("=");
    if (name.trim() === key) return rest.join("=").trim();
  }
  return "";
}

function publicKeyOf(cert: X509Certificate): { info: PublicKeyInfo; label: string } {
  const key = cert.publicKey;
  const type = key.asymmetricKeyType ?? "unknown";
  const details = key.asymmetricKeyDetails ?? {};
  try {
    const jwk = key.export({ format: "jwk" }) as Record<string, string>;
    if (jwk.kty === "RSA") {
      const bits = details.modulusLength ?? 0;
      return { info: { kty: "RSA", n: jwk.n, e: jwk.e, bits }, label: `RSA ${bits}` };
    }
    if (jwk.kty === "EC")
      return { info: { kty: "EC", crv: jwk.crv, x: jwk.x, y: jwk.y }, label: `EC ${jwk.crv}` };
    if (jwk.kty === "OKP") return { info: { kty: "OKP", crv: jwk.crv, x: jwk.x }, label: jwk.crv };
  } catch {
    // A key type Node can't write as JWK (RSA-PSS on older versions, for example).
  }
  const label =
    type === "rsa-pss" ? `RSA-PSS ${details.modulusLength ?? ""}`.trim() : type.toUpperCase();
  return { info: { kty: "other", label }, label };
}

export function describeCert(cert: X509Certificate): CertDetails {
  const names = (cert.subjectAltName ?? "")
    .split(/,\s*/)
    .map((item) => item.replace(/^(DNS|IP Address):/, "").trim())
    .filter((item) => (item !== "" && !item.includes(":")) || isIP(item) === 6);
  const cn = part(cert.subject, "CN");
  const issuerName =
    part(cert.issuer, "CN") || part(cert.issuer, "O") || cert.issuer.split("\n")[0] || "";
  const issuerOrg = part(cert.issuer, "O");
  const issued = isoDate(cert.validFrom);
  const expires = isoDate(cert.validTo);
  const key = publicKeyOf(cert);
  let selfSigned: boolean;
  try {
    selfSigned = cert.checkIssued(cert) && cert.verify(cert.publicKey);
  } catch {
    selfSigned = false;
  }
  return {
    commonName: cn || names[0] || part(cert.subject, "O") || "Certificate",
    names: [...new Set(names)],
    issuer: issuerOrg && issuerOrg !== issuerName ? `${issuerName} (${issuerOrg})` : issuerName,
    issued: issued.date,
    expires: expires.date,
    expiresAt: expires.at,
    serial: cert.serialNumber.toUpperCase(),
    fingerprint: cert.fingerprint256,
    keyLabel: key.label,
    publicKey: key.info,
    selfSigned,
    pem: cert.toString().trim(),
  };
}

/**
 * Reads a public certificate from what was uploaded: PEM text (one or a whole chain) or a binary
 * DER file. Refuses anything that contains a private key. When there is a chain, the certificate
 * that isn't a CA (the server's own) is used.
 */
export function readCertificate(bytes: Buffer): { details: CertDetails; others: number } {
  if (bytes.length > 256 * 1024)
    throw new Error("That file is too big for a certificate (over 256 KB).");
  const text = bytes.toString("latin1");
  if (PRIVATE.test(text)) throw new PrivateKeyRefused();
  const certs: X509Certificate[] = [];
  const blocks = text.match(PEM_CERT);
  if (blocks) {
    for (const block of blocks) {
      try {
        certs.push(new X509Certificate(block));
      } catch {
        // Skip a damaged block; the others may be fine.
      }
    }
  } else if (/-----BEGIN /.test(text)) {
    const kind = text.match(/-----BEGIN ([A-Z0-9 ]+)-----/)?.[1] ?? "";
    throw new Error(
      kind.includes("REQUEST")
        ? "This is a certificate request (CSR), not a certificate. Upload the certificate you got back from the issuer."
        : `This file holds "${kind}", not a certificate.`,
    );
  } else {
    try {
      certs.push(new X509Certificate(bytes));
    } catch {
      throw new Error(
        "Could not read a certificate in that file. A .pfx or .p12 file also holds the private key, so it isn't accepted: export the certificate alone (.cer or .crt) and upload that.",
      );
    }
  }
  if (!certs.length) throw new Error("Could not read a certificate in that file.");
  const leaf = certs.find((cert) => !cert.ca) ?? certs[0];
  return { details: describeCert(leaf), others: certs.length - 1 };
}

/** "vpn.example.com:8443" or "vpn.example.com" (port 443). */
export function parseSite(input: string): { host: string; port: number } {
  let value = input
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "");
  let port = 443;
  const v6 = value.match(/^\[([^\]]+)\](?::(\d+))?$/);
  if (v6) {
    value = v6[1];
    if (v6[2]) port = Number(v6[2]);
  } else if (/^[^:]+:\d+$/.test(value)) {
    const [host, p] = value.split(":");
    value = host;
    port = Number(p);
  }
  if (!value || !/^[a-z0-9.\-:_]+$/i.test(value))
    throw new Error("Type a hostname or address, like vpn.example.com or 10.0.0.5:8443.");
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("The port must be between 1 and 65535.");
  return { host: value.toLowerCase(), port };
}

/**
 * Connects the way a browser would and reads the certificate the site shows. Nothing is sent
 * besides the TLS hello. An untrusted certificate is still read; the reason is reported.
 */
export function fetchSiteCertificate(
  host: string,
  port: number,
  timeoutMs = 8000,
): Promise<{ details: CertDetails; trusted: boolean; problem: string | null }> {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      socket.destroy();
      fn();
    };
    const socket = tls.connect({
      host,
      port,
      servername: isIP(host) ? undefined : host,
      rejectUnauthorized: false,
      ALPNProtocols: ["http/1.1"],
    });
    socket.setTimeout(timeoutMs, () =>
      finish(() =>
        reject(new Error(`No answer from ${host}:${port} within ${timeoutMs / 1000} seconds.`)),
      ),
    );
    socket.once("secureConnect", () => {
      const peer = socket.getPeerX509Certificate?.();
      const trusted = socket.authorized;
      const reason = socket.authorizationError ? String(socket.authorizationError) : null;
      finish(() => {
        if (!peer) return reject(new Error(`${host}:${port} didn't send a certificate.`));
        try {
          resolve({
            details: describeCert(peer),
            trusted,
            problem: trusted ? null : trustText(reason),
          });
        } catch (err) {
          reject(err);
        }
      });
    });
    socket.once("error", (err: NodeJS.ErrnoException) =>
      finish(() => reject(new Error(connectText(err, host, port)))),
    );
  });
}

function trustText(code: string | null): string {
  switch (code) {
    case "DEPTH_ZERO_SELF_SIGNED_CERT":
    case "SELF_SIGNED_CERT_IN_CHAIN":
      return "Self-signed: browsers won't trust it unless it's installed on them.";
    case "UNABLE_TO_GET_ISSUER_CERT_LOCALLY":
    case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
      return "Issued by a CA this server doesn't know (an internal CA, or the site doesn't send its chain).";
    case "CERT_HAS_EXPIRED":
      return "The certificate has expired.";
    case "ERR_TLS_CERT_ALTNAME_INVALID":
      return "The certificate isn't for this name.";
    default:
      return code ? `Not trusted (${code}).` : "Not trusted.";
  }
}

function connectText(err: NodeJS.ErrnoException, host: string, port: number): string {
  switch (err.code) {
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return `Could not find ${host}. Check the name.`;
    case "ECONNREFUSED":
      return `${host} refused the connection on port ${port}.`;
    case "EHOSTUNREACH":
    case "ENETUNREACH":
      return `${host} can't be reached from this server.`;
    case "ECONNRESET":
      return `${host}:${port} closed the connection. It may not speak TLS on that port.`;
    default:
      return /wrong version number|unknown protocol|packet length/i.test(err.message)
        ? `${host}:${port} doesn't speak TLS on that port.`
        : `Could not read the certificate: ${err.message}`;
  }
}
