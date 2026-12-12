import type { PublicKeyInfo } from "./types.ts";

/**
 * Checks a private key against a certificate's public key, entirely in the browser.
 *
 * The key is read here and never sent anywhere: this file has no network calls and is not a server
 * function. It reads the key's structure (DER) and compares its public part (the RSA modulus or
 * the EC point) with the certificate's. No signing, no WebCrypto, so it also works when PortBee is
 * opened over plain http.
 */

export type KeyCheck =
  | { result: "match"; keyLabel: string }
  | { result: "mismatch"; keyLabel: string; message: string }
  | { result: "cannot"; message: string };

type Der = { tag: number; start: number; end: number; next: number };

function readDer(bytes: Uint8Array, pos: number): Der {
  if (pos + 2 > bytes.length) throw new Error("short");
  const tag = bytes[pos];
  let len = bytes[pos + 1];
  let start = pos + 2;
  if (len & 0x80) {
    const count = len & 0x7f;
    if (count === 0 || count > 4 || start + count > bytes.length) throw new Error("length");
    len = 0;
    for (let i = 0; i < count; i++) len = len * 256 + bytes[start + i];
    start += count;
  }
  const end = start + len;
  if (end > bytes.length) throw new Error("overrun");
  return { tag, start, end, next: end };
}

function children(bytes: Uint8Array, node: Der): Der[] {
  const out: Der[] = [];
  let pos = node.start;
  while (pos < node.end) {
    const child = readDer(bytes, pos);
    out.push(child);
    pos = child.next;
  }
  return out;
}

function content(bytes: Uint8Array, node: Der): Uint8Array {
  return bytes.subarray(node.start, node.end);
}

function oid(bytes: Uint8Array): string {
  const parts = [Math.floor(bytes[0] / 40), bytes[0] % 40];
  let value = 0;
  for (let i = 1; i < bytes.length; i++) {
    value = value * 128 + (bytes[i] & 0x7f);
    if (!(bytes[i] & 0x80)) {
      parts.push(value);
      value = 0;
    }
  }
  return parts.join(".");
}

function trimZeros(bytes: Uint8Array): Uint8Array {
  let i = 0;
  while (i < bytes.length - 1 && bytes[i] === 0) i++;
  return bytes.subarray(i);
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  const x = trimZeros(a);
  const y = trimZeros(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function fromBase64(text: string): Uint8Array {
  const clean = text
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .replace(/[^A-Za-z0-9+/]/g, "");
  const padded = clean + "=".repeat((4 - (clean.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

const CURVES: Record<string, string> = {
  "1.2.840.10045.3.1.7": "P-256",
  "1.3.132.0.34": "P-384",
  "1.3.132.0.35": "P-521",
};
const RSA = "1.2.840.113549.1.1.1";
const RSA_PSS = "1.2.840.113549.1.1.10";
const EC = "1.2.840.10045.2.1";
const ED25519 = "1.3.101.112";
const ED448 = "1.3.101.113";

type KeyPublic =
  | { kty: "RSA"; n: Uint8Array; bits: number }
  | { kty: "EC"; crv: string | null; point: Uint8Array | null }
  | { kty: "OKP"; crv: string; x: Uint8Array | null };

/** PKCS#1 RSAPrivateKey: version, n, e, d ... */
function fromPkcs1(bytes: Uint8Array, node: Der): KeyPublic {
  const parts = children(bytes, node);
  if (parts.length < 3 || parts[1].tag !== 0x02) throw new Error("not rsa");
  const n = trimZeros(content(bytes, parts[1]));
  return { kty: "RSA", n, bits: n.length * 8 - Math.clz32(n[0]) + 24 };
}

/** SEC1 ECPrivateKey: version, d, [0] curve, [1] public point. */
function fromSec1(bytes: Uint8Array, node: Der, curve: string | null): KeyPublic {
  const parts = children(bytes, node);
  if (parts.length < 2 || parts[1].tag !== 0x04) throw new Error("not ec");
  let crv = curve;
  let point: Uint8Array | null = null;
  for (const part of parts.slice(2)) {
    const inner = children(bytes, part)[0];
    if (!inner) continue;
    if (part.tag === 0xa0 && inner.tag === 0x06) crv = CURVES[oid(content(bytes, inner))] ?? crv;
    if (part.tag === 0xa1 && inner.tag === 0x03) point = content(bytes, inner).subarray(1); // skip "unused bits"
  }
  return { kty: "EC", crv, point };
}

/** PKCS#8 PrivateKeyInfo: version, algorithm, key (and, in v2, the public key). */
function fromPkcs8(bytes: Uint8Array, node: Der): KeyPublic {
  const parts = children(bytes, node);
  if (parts.length < 3 || parts[1].tag !== 0x30 || parts[2].tag !== 0x04)
    throw new Error("not pkcs8");
  const alg = children(bytes, parts[1]);
  const algOid = oid(content(bytes, alg[0]));
  const inner = readDer(bytes, parts[2].start);
  if (algOid === RSA || algOid === RSA_PSS) return fromPkcs1(bytes, inner);
  if (algOid === EC) {
    const curve = alg[1]?.tag === 0x06 ? (CURVES[oid(content(bytes, alg[1]))] ?? null) : null;
    return fromSec1(bytes, inner, curve);
  }
  if (algOid === ED25519 || algOid === ED448) {
    const pub = parts.find((part) => part.tag === 0x81);
    return {
      kty: "OKP",
      crv: algOid === ED25519 ? "Ed25519" : "Ed448",
      x: pub ? content(bytes, pub).subarray(1) : null,
    };
  }
  throw new Error("unknown algorithm");
}

function readKey(der: Uint8Array, label: string): KeyPublic {
  const top = readDer(der, 0);
  if (top.tag !== 0x30) throw new Error("not a sequence");
  if (label === "RSA") return fromPkcs1(der, top);
  if (label === "EC") return fromSec1(der, top, null);
  for (const attempt of [fromPkcs8, fromPkcs1, (b: Uint8Array, n: Der) => fromSec1(b, n, null)]) {
    try {
      return attempt(der, top);
    } catch {
      // try the next layout
    }
  }
  throw new Error("unknown key");
}

function labelOf(key: KeyPublic): string {
  if (key.kty === "RSA") return `RSA ${key.bits}`;
  if (key.kty === "EC") return key.crv ? `EC ${key.crv}` : "EC";
  return key.crv;
}

function certLabel(pub: PublicKeyInfo): string {
  if (pub.kty === "RSA") return `RSA ${pub.bits}`;
  if (pub.kty === "EC") return `EC ${pub.crv}`;
  if (pub.kty === "OKP") return pub.crv;
  return pub.label;
}

/**
 * True when a file is (or contains) a private key or a .pfx/.p12 bundle, so the browser can refuse
 * it before anything is sent. A certificate's DER starts with a SEQUENCE inside the SEQUENCE; keys
 * and PKCS#12 bundles start with a version number (INTEGER).
 */
export function looksPrivate(bytes: Uint8Array): boolean {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.length, 300_000)));
  if (/PRIVATE KEY-----|PuTTY-User-Key-File/.test(head)) return true;
  if (bytes[0] !== 0x30) return false;
  try {
    const top = readDer(bytes, 0);
    return readDer(bytes, top.start).tag === 0x02;
  } catch {
    return false;
  }
}

/** text: what was pasted or the file read as text. bytes: the file, for binary (DER) keys. */
export function checkPrivateKey(
  input: { text?: string; bytes?: Uint8Array },
  pub: PublicKeyInfo,
): KeyCheck {
  const text = input.text ?? "";
  if (/ENCRYPTED PRIVATE KEY|Proc-Type:\s*4,ENCRYPTED/i.test(text)) {
    return {
      result: "cannot",
      message:
        "This key is protected by a password, so it can't be read here. Check a copy without the password on the server itself.",
    };
  }
  if (/BEGIN OPENSSH PRIVATE KEY/.test(text)) {
    return {
      result: "cannot",
      message: "This is an SSH key (OpenSSH format), not a certificate key.",
    };
  }
  if (/BEGIN CERTIFICATE/.test(text) && !/PRIVATE KEY/.test(text)) {
    return {
      result: "cannot",
      message: "This is a certificate. Pick the private key file instead (usually .key).",
    };
  }
  if (/PuTTY-User-Key-File/.test(text))
    return { result: "cannot", message: "This is a PuTTY key, not a certificate key." };
  if (pub.kty === "other")
    return { result: "cannot", message: `Keys of this type (${pub.label}) can't be checked here.` };

  let der: Uint8Array | null = null;
  let label = "";
  const block = text.match(
    /-----BEGIN ((?:RSA |EC )?)PRIVATE KEY-----([\s\S]+?)-----END \1PRIVATE KEY-----/,
  );
  try {
    if (block) {
      label = block[1].trim();
      der = fromBase64(block[2]);
    } else if (input.bytes && input.bytes.length && input.bytes[0] === 0x30) {
      der = input.bytes;
    } else if (/^[A-Za-z0-9+/=\s]{100,}$/.test(text.trim())) {
      der = fromBase64(text);
    }
  } catch {
    der = null;
  }
  if (!der)
    return {
      result: "cannot",
      message:
        "Could not find a private key. Paste the whole key, including the BEGIN and END lines, or pick the .key file.",
    };

  let key: KeyPublic;
  try {
    key = readKey(der, label);
  } catch {
    return {
      result: "cannot",
      message:
        "Could not read this private key. It may be damaged or in a format this check doesn't know.",
    };
  }
  const keyLabel = labelOf(key);
  if (key.kty !== pub.kty) {
    return {
      result: "mismatch",
      keyLabel,
      message: `This is an ${keyLabel} key; the certificate has an ${certLabel(pub)} key. They don't belong together.`,
    };
  }
  if (key.kty === "RSA" && pub.kty === "RSA") {
    return same(key.n, fromBase64(pub.n))
      ? { result: "match", keyLabel }
      : { result: "mismatch", keyLabel, message: "This key does not belong to this certificate." };
  }
  if (key.kty === "EC" && pub.kty === "EC") {
    if (key.crv && key.crv !== pub.crv) {
      return {
        result: "mismatch",
        keyLabel,
        message: `This key uses ${key.crv}; the certificate uses ${pub.crv}. They don't belong together.`,
      };
    }
    if (!key.point)
      return {
        result: "cannot",
        message: "This EC key file doesn't include its public part, so it can't be compared here.",
      };
    const x = fromBase64(pub.x);
    const y = fromBase64(pub.y);
    const size = x.length;
    const ok =
      key.point[0] === 0x04 &&
      key.point.length === 1 + size * 2 &&
      same(key.point.subarray(1, 1 + size), x) &&
      same(key.point.subarray(1 + size), y);
    return ok
      ? { result: "match", keyLabel }
      : { result: "mismatch", keyLabel, message: "This key does not belong to this certificate." };
  }
  if (key.kty === "OKP" && pub.kty === "OKP") {
    if (key.crv !== pub.crv)
      return {
        result: "mismatch",
        keyLabel,
        message: "This key and the certificate use different key types.",
      };
    if (!key.x)
      return {
        result: "cannot",
        message: `This ${key.crv} key file doesn't include its public part, so it can't be compared here.`,
      };
    return same(key.x, fromBase64(pub.x))
      ? { result: "match", keyLabel }
      : { result: "mismatch", keyLabel, message: "This key does not belong to this certificate." };
  }
  return { result: "cannot", message: "This key can't be compared here." };
}
