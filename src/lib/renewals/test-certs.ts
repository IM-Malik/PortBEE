import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";

/**
 * Makes throwaway self-signed certificates for the tests, so no key or certificate files are kept
 * in the project. A tiny DER writer: just enough X.509 for Node to read it back.
 */
function len(n: number): number[] {
  if (n < 0x80) return [n];
  const bytes: number[] = [];
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return [0x80 | bytes.length, ...bytes];
}
const tlv = (tag: number, body: Buffer) =>
  Buffer.concat([Buffer.from([tag, ...len(body.length)]), body]);
const seq = (...parts: Buffer[]) => tlv(0x30, Buffer.concat(parts));
const set = (...parts: Buffer[]) => tlv(0x31, Buffer.concat(parts));

function oid(text: string): Buffer {
  const [a, b, ...rest] = text.split(".").map(Number);
  const out = [a * 40 + b];
  for (const value of rest) {
    const chunk = [value & 0x7f];
    let v = value >> 7;
    while (v > 0) {
      chunk.unshift((v & 0x7f) | 0x80);
      v >>= 7;
    }
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

function utcTime(date: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, "0");
  const text = `${pad(date.getUTCFullYear() % 100)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return tlv(0x17, Buffer.from(text));
}

const name = (cn: string) => seq(set(seq(oid("2.5.4.3"), tlv(0x0c, Buffer.from(cn)))));

export function makeCert(options: {
  keys: { privateKey: KeyObject; publicKey: KeyObject };
  cn: string;
  dns?: string[];
  ips?: number[][];
  days: number;
}): string {
  const isRsa = options.keys.privateKey.asymmetricKeyType === "rsa";
  const alg = isRsa
    ? seq(oid("1.2.840.113549.1.1.11"), Buffer.from([0x05, 0x00]))
    : seq(oid("1.2.840.10045.4.3.2"));
  const now = new Date();
  const end = new Date(now.getTime() + options.days * 86_400_000);
  const sanItems = [
    ...(options.dns ?? []).map((dns) => tlv(0x82, Buffer.from(dns))),
    ...(options.ips ?? []).map((ip) => tlv(0x87, Buffer.from(ip))),
  ];
  const extensions = sanItems.length
    ? [tlv(0xa3, seq(seq(oid("2.5.29.17"), tlv(0x04, seq(...sanItems)))))]
    : [];
  const spki = options.keys.publicKey.export({ type: "spki", format: "der" });
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, Buffer.from([0x01, 0x23, 0x45])),
    alg,
    name(options.cn),
    seq(utcTime(new Date(now.getTime() - 86_400_000)), utcTime(end)),
    name(options.cn),
    spki,
    ...extensions,
  );
  const signature = sign("sha256", tbs, options.keys.privateKey);
  const der = seq(tbs, alg, tlv(0x03, Buffer.concat([Buffer.from([0]), signature])));
  const body = der
    .toString("base64")
    .match(/.{1,64}/g)!
    .join("\n");
  return `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`;
}

export function rsaKeys() {
  return generateKeyPairSync("rsa", { modulusLength: 2048 });
}

export function ecKeys() {
  return generateKeyPairSync("ec", { namedCurve: "P-256" });
}
