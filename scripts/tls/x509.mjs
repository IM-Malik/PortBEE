/**
 * Just enough X.509 to make a self-signed server certificate, or a certificate signing request
 * (CSR) for a company CA or firewall to sign, with Node's own crypto: no openssl, no packages.
 * Keys are ECDSA P-256, which every browser accepts.
 */
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { isIP } from "node:net";

// ---- DER ---------------------------------------------------------------------------------------

/** @param {number} n */
function len(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
/** @param {number} tag @param {...Buffer} parts */
const tlv = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), len(body.length), body]);
};
/** @param {...Buffer} parts */
const seq = (...parts) => tlv(0x30, ...parts);
/** @param {...Buffer} parts */
const set = (...parts) => tlv(0x31, ...parts);
/** @param {number} n @param {...Buffer} parts */
const explicit = (n, ...parts) => tlv(0xa0 + n, ...parts);
/** @param {Buffer} buf */
const octets = (buf) => tlv(0x04, buf);
/** @param {Buffer} buf */
const bits = (buf) => tlv(0x03, Buffer.from([0]), buf);
/** @param {string} text */
const utf8 = (text) => tlv(0x0c, Buffer.from(text, "utf8"));
/** @param {boolean} v */
const bool = (v) => tlv(0x01, Buffer.from([v ? 0xff : 0]));

/** @param {Buffer} buf */
function int(buf) {
  let b = buf;
  while (b.length > 1 && b[0] === 0 && !(b[1] & 0x80)) b = b.subarray(1);
  return tlv(0x02, b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
}

/** @param {string} text */
function oid(text) {
  const [a, b, ...rest] = text.split(".").map(Number);
  const out = [40 * a + b];
  for (const n of rest) {
    const chunk = [n & 0x7f];
    for (let v = Math.floor(n / 128); v > 0; v = Math.floor(v / 128))
      chunk.unshift((v & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

/** @param {Date} date */
function time(date) {
  /** @param {number} n */
  const p = (n) => String(n).padStart(2, "0");
  const y = date.getUTCFullYear();
  const body = `${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z`;
  // UTCTime up to 2049, GeneralizedTime after (RFC 5280).
  return y < 2050
    ? tlv(0x17, Buffer.from(`${String(y).slice(2)}${body}`))
    : tlv(0x18, Buffer.from(`${y}${body}`));
}

const ECDSA_SHA256 = seq(oid("1.2.840.10045.4.3.2"));

/** @param {string} commonName */
function name(commonName) {
  return seq(
    set(seq(oid("2.5.4.10"), utf8("PortBee"))),
    set(seq(oid("2.5.4.3"), utf8(commonName))),
  );
}

/** @param {string} ip */
function ipBytes(ip) {
  if (isIP(ip) === 4) return Buffer.from(ip.split(".").map(Number));
  // IPv6: expand "::" and write 8 groups of 2 bytes.
  const [head, tail = ""] = ip.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
  return Buffer.concat(
    groups.map((/** @type {string} */ g) => Buffer.from(g.padStart(4, "0"), "hex")),
  );
}

/** @param {string[]} names @param {Buffer} spki */
function extensions(names, spki) {
  /** @param {string} id @param {boolean} critical @param {Buffer} value */
  const ext = (id, critical, value) =>
    seq(oid(id), ...(critical ? [bool(true)] : []), octets(value));
  const san = names.map((item) =>
    isIP(item) ? tlv(0x87, ipBytes(item)) : tlv(0x82, Buffer.from(item, "ascii")),
  );
  return [
    ext("2.5.29.19", true, seq()), // basicConstraints: not a CA
    ext("2.5.29.15", true, tlv(0x03, Buffer.from([7, 0x80]))), // keyUsage: digitalSignature
    ext("2.5.29.37", false, seq(oid("1.3.6.1.5.5.7.3.1"))), // extKeyUsage: serverAuth
    ext("2.5.29.17", false, seq(...san)), // subjectAltName: what browsers check
    ext("2.5.29.14", false, octets(createHash("sha1").update(spki).digest())), // subjectKeyIdentifier
  ];
}

/** @param {string} label @param {Buffer} der */
const pem = (label, der) =>
  `-----BEGIN ${label}-----\n${(der.toString("base64").match(/.{1,64}/g) ?? []).join("\n")}\n-----END ${label}-----\n`;

function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { privateKey, spki: publicKey.export({ type: "spki", format: "der" }) };
}

/**
 * Checks and tidies the names: DNS names and IP addresses, no duplicates, the first is the common name.
 * @param {string[]} names @returns {string[]}
 */
export function cleanNames(names) {
  /** @type {string[]} */
  const out = [];
  for (const raw of names) {
    const item = String(raw).trim().toLowerCase();
    if (!item || out.includes(item)) continue;
    if (
      !isIP(item) &&
      !/^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(item)
    ) {
      throw new Error(`"${raw}" is not a host name or IP address.`);
    }
    out.push(item);
  }
  if (!out.length) throw new Error("Give at least one host name or IP address.");
  return out;
}

/** A self-signed certificate for `names`, valid for `days`. Returns PEM text for the key and the certificate. */
/** @param {string[]} names @param {number} [days] @returns {{ key: string; cert: string }} */
export function selfSigned(names, days = 825) {
  const list = cleanNames(names);
  const { privateKey, spki } = keyPair();
  const now = new Date(Date.now() - 5 * 60_000); // a little slack for clocks that run behind
  const until = new Date(now.getTime() + days * 86_400_000);
  const serial = randomBytes(16);
  serial[0] &= 0x7f;
  const subject = name(list[0]);
  const tbs = seq(
    explicit(0, int(Buffer.from([2]))), // version 3
    int(serial),
    ECDSA_SHA256,
    subject, // issuer: itself
    seq(time(now), time(until)),
    subject,
    spki,
    explicit(3, seq(...extensions(list, spki))),
  );
  const signature = sign("sha256", tbs, { key: privateKey, dsaEncoding: "der" });
  return {
    key: String(privateKey.export({ type: "pkcs8", format: "pem" })),
    cert: pem("CERTIFICATE", seq(tbs, ECDSA_SHA256, bits(signature))),
  };
}

/** A key and a certificate signing request for `names`, for a company CA or firewall to sign. */
/** @param {string[]} names @returns {{ key: string; csr: string }} */
export function signingRequest(names) {
  const list = cleanNames(names);
  const { privateKey, spki } = keyPair();
  const info = seq(
    int(Buffer.from([0])),
    name(list[0]),
    spki,
    // attributes [0]: extensionRequest, so the CA sees the names it should include
    explicit(
      0,
      seq(
        oid("1.2.840.113549.1.9.14"),
        set(seq(...extensions(list, spki).filter((_, i) => i !== 4))),
      ),
    ),
  );
  const signature = sign("sha256", info, { key: privateKey, dsaEncoding: "der" });
  return {
    key: String(privateKey.export({ type: "pkcs8", format: "pem" })),
    csr: pem("CERTIFICATE REQUEST", seq(info, ECDSA_SHA256, bits(signature))),
  };
}
