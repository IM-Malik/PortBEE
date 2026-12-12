import { randomBytes } from "node:crypto";
import dgram from "node:dgram";
import dns from "node:dns/promises";
import net from "node:net";

const NAME_TIMEOUT_MS = 800;

/** DNS, then Windows/Samba (SMB and NetBIOS), then Linux/macOS mDNS. */
export async function lookupHostname(ip: string): Promise<string | null> {
  if (!isIpv4(ip)) {
    return shortHost(await reverseDns(ip));
  }
  const [fromDns, fromSmb, fromNetbios, fromMdns] = await Promise.all([
    reverseDns(ip),
    smbComputerName(ip),
    netbiosName(ip),
    mdnsName(ip),
  ]);
  return shortHost(fromDns) ?? shortHost(fromSmb) ?? shortHost(fromNetbios) ?? shortHost(fromMdns);
}

export function shortHost(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.replace(/\0/g, "").trim().replace(/\.$/, "");
  if (!trimmed || trimmed === "*") return null;
  const short =
    trimmed
      .replace(/\.local$/i, "")
      .split(".")[0]
      ?.trim() ?? "";
  if (!short || short.length > 63 || !/[a-z]/i.test(short)) return null;
  if (isIpv4(short)) return null;
  return short;
}

async function reverseDns(ip: string): Promise<string | null> {
  try {
    const names = await Promise.race([
      dns.reverse(ip),
      new Promise<string[]>((_, reject) =>
        setTimeout(() => reject(new Error("timeout")), NAME_TIMEOUT_MS),
      ),
    ]);
    return names[0] ?? null;
  } catch {
    return null;
  }
}

function netbiosName(ip: string): Promise<string | null> {
  return udpQuery(ip, 137, netbiosQuery(), (msg) => parseNetbios(msg));
}

function mdnsName(ip: string): Promise<string | null> {
  const query = mdnsQuery(ip);
  return new Promise((resolve) => {
    const socket = dgram.createSocket("udp4");
    let finished = false;
    const timer = setTimeout(() => finish(null), NAME_TIMEOUT_MS);
    const finish = (value: string | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      socket.removeAllListeners();
      try {
        socket.close();
      } catch {
        // The socket may not be open yet.
      }
      resolve(value);
    };
    socket.on("error", () => finish(null));
    socket.on("message", (msg) => {
      const name = parsePtr(msg);
      if (name) finish(name);
    });
    socket.send(query, 5353, ip, () => {
      if (finished) return;
      try {
        socket.send(query, 5353, "224.0.0.251", () => {});
      } catch {
        // Multicast is optional. The direct query is enough when it is answered.
      }
    });
  });
}

function udpQuery(
  ip: string,
  port: number,
  packet: Buffer,
  parse: (msg: Buffer) => string | null,
): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = dgram.createSocket("udp4");
    let finished = false;
    const timer = setTimeout(() => finish(null), NAME_TIMEOUT_MS);
    const finish = (value: string | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      socket.removeAllListeners();
      try {
        socket.close();
      } catch {
        // The socket may not be open yet.
      }
      resolve(value);
    };
    socket.on("error", () => finish(null));
    socket.on("message", (msg) => {
      if (msg.length >= 2 && packet.length >= 2 && msg.readUInt16BE(0) !== packet.readUInt16BE(0))
        return;
      finish(parse(msg));
    });
    socket.send(packet, port, ip, (err) => {
      if (err) finish(null);
    });
  });
}

function netbiosQuery(): Buffer {
  const packet = Buffer.alloc(50);
  packet.writeUInt16BE(randomBytes(2).readUInt16BE(0), 0);
  packet.writeUInt16BE(1, 4);
  packet[12] = 32;
  packet.write("CKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", 13, "ascii");
  packet.writeUInt16BE(0x0021, 46);
  packet.writeUInt16BE(1, 48);
  return packet;
}

export function parseNetbios(packet: Buffer): string | null {
  if (packet.length < 56) return null;
  let offset = skipName(packet, 12);
  offset += 4;
  if (packet.readUInt16BE(6) < 1) return null;
  offset = skipName(packet, offset);
  const type = packet.readUInt16BE(offset);
  offset += 8;
  const rdlen = packet.readUInt16BE(offset);
  offset += 2;
  if (type !== 0x21 || offset + rdlen > packet.length || rdlen < 1) return null;
  const count = packet[offset];
  offset += 1;
  let computer: string | null = null;
  let server: string | null = null;
  for (let i = 0; i < count && offset + 18 <= packet.length; i++) {
    const name = packet
      .subarray(offset, offset + 15)
      .toString("ascii")
      .replace(/[\s\0]+$/g, "");
    const suffix = packet[offset + 15];
    const flags = packet.readUInt16BE(offset + 16);
    offset += 18;
    if (!name || name === "*" || flags & 0x8000) continue;
    if (suffix === 0x00 && !computer) computer = name;
    if (suffix === 0x20 && !server) server = name;
  }
  return computer ?? server;
}

function mdnsQuery(ip: string): Buffer {
  const labels = [...ip.split(".").reverse(), "in-addr", "arpa"];
  const parts = labels.map((label) =>
    Buffer.concat([Buffer.from([label.length]), Buffer.from(label)]),
  );
  const question = Buffer.concat([...parts, Buffer.from([0]), uint16(12), uint16(0x8001)]);
  const header = Buffer.alloc(12);
  header.writeUInt16BE(randomBytes(2).readUInt16BE(0) || 1, 0);
  header.writeUInt16BE(1, 4);
  return Buffer.concat([header, question]);
}

export function parsePtr(packet: Buffer): string | null {
  if (packet.length < 12) return null;
  const answers = packet.readUInt16BE(6);
  if (answers < 1) return null;
  let offset = skipName(packet, 12) + 4;
  for (let i = 0; i < answers && offset + 12 <= packet.length; i++) {
    offset = skipName(packet, offset);
    if (offset + 10 > packet.length) return null;
    const type = packet.readUInt16BE(offset);
    offset += 8;
    const rdlen = packet.readUInt16BE(offset);
    offset += 2;
    if (offset + rdlen > packet.length) return null;
    if (type === 12) {
      const name = readName(packet, offset).name;
      if (name) return name;
    }
    offset += rdlen;
  }
  return null;
}

function smbComputerName(ip: string): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: ip, port: 445 });
    let buf = Buffer.alloc(0);
    let stage = 0;
    let finished = false;
    const timer = setTimeout(() => finish(null), NAME_TIMEOUT_MS);
    const finish = (value: string | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(NAME_TIMEOUT_MS);
    socket.on("timeout", () => finish(null));
    socket.on("error", () => finish(null));
    socket.on("connect", () => socket.write(smb2Negotiate()));
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 4) {
        const length = buf.readUIntBE(1, 3);
        if (buf.length < 4 + length) return;
        const message = buf.subarray(4, 4 + length);
        buf = buf.subarray(4 + length);
        const name = parseNtlmComputer(message);
        if (name) {
          finish(name);
          return;
        }
        if (stage === 0) {
          stage = 1;
          socket.write(smb2SessionSetup());
        } else {
          finish(null);
        }
      }
    });
  });
}

function smb2Negotiate(): Buffer {
  const dialects = [0x0202, 0x0210, 0x0300, 0x0302];
  const body = Buffer.alloc(36 + dialects.length * 2);
  body.writeUInt16LE(36, 0);
  body.writeUInt16LE(dialects.length, 2);
  body.writeUInt16LE(1, 4);
  randomBytes(16).copy(body, 12);
  dialects.forEach((dialect, index) => body.writeUInt16LE(dialect, 36 + index * 2));
  return wrapSmb2(0, body, 0);
}

function smb2SessionSetup(): Buffer {
  const ntlm = Buffer.alloc(32);
  ntlm.write("NTLMSSP\0", 0, "ascii");
  ntlm.writeUInt32LE(1, 8);
  ntlm.writeUInt32LE(0xa0088205, 12);
  ntlm.writeUInt32LE(32, 20);
  ntlm.writeUInt32LE(32, 28);
  const body = Buffer.alloc(24 + ntlm.length);
  body.writeUInt16LE(25, 0);
  body[3] = 1;
  body.writeUInt16LE(88, 12);
  body.writeUInt16LE(ntlm.length, 14);
  ntlm.copy(body, 24);
  return wrapSmb2(1, body, 1);
}

function wrapSmb2(command: number, body: Buffer, messageId: number): Buffer {
  const header = Buffer.alloc(64);
  header[0] = 0xfe;
  header.write("SMB", 1, "ascii");
  header.writeUInt16LE(64, 4);
  header.writeUInt16LE(command, 12);
  header.writeUInt16LE(1, 14);
  header.writeBigUInt64LE(BigInt(messageId), 24);
  const smb = Buffer.concat([header, body]);
  const framed = Buffer.alloc(4 + smb.length);
  framed.writeUInt32BE(smb.length, 0);
  smb.copy(framed, 4);
  return framed;
}

export function parseNtlmComputer(packet: Buffer): string | null {
  const signature = Buffer.from("NTLMSSP\0", "ascii");
  const at = packet.indexOf(signature);
  if (at < 0 || at + 48 > packet.length) return null;
  const msg = packet.subarray(at);
  if (msg.readUInt32LE(8) !== 2) return null;
  const infoLen = msg.readUInt16LE(40);
  const infoOff = msg.readUInt32LE(44);
  let computer: string | null = null;
  let dns: string | null = null;
  if (infoLen > 0 && infoOff + infoLen <= msg.length) {
    let offset = infoOff;
    const end = infoOff + infoLen;
    while (offset + 4 <= end) {
      const type = msg.readUInt16LE(offset);
      const len = msg.readUInt16LE(offset + 2);
      offset += 4;
      if (type === 0 || offset + len > end) break;
      const text = decodeName(msg.subarray(offset, offset + len));
      if (type === 1 && text) computer = text;
      if (type === 3 && text) dns = text;
      offset += len;
    }
  }
  if (computer || dns) return computer ?? dns;
  const targetLen = msg.readUInt16LE(12);
  const targetOff = msg.readUInt32LE(16);
  if (targetLen > 0 && targetOff + targetLen <= msg.length) {
    return decodeName(msg.subarray(targetOff, targetOff + targetLen));
  }
  return null;
}

function decodeName(buf: Buffer): string {
  if (buf.length >= 2 && buf.length % 2 === 0 && buf[1] === 0)
    return buf.toString("utf16le").replace(/\0/g, "");
  return buf.toString("latin1").replace(/\0/g, "");
}

function skipName(buf: Buffer, offset: number): number {
  let cursor = offset;
  for (let guard = 0; cursor < buf.length && guard < 40; guard++) {
    const len = buf[cursor];
    if (len === 0) return cursor + 1;
    if ((len & 0xc0) === 0xc0) return cursor + 2;
    cursor += 1 + len;
  }
  return cursor;
}

function readName(buf: Buffer, offset: number): { name: string } {
  const labels: string[] = [];
  let cursor = offset;
  const seen = new Set<number>();
  while (cursor < buf.length && !seen.has(cursor)) {
    seen.add(cursor);
    const len = buf[cursor];
    if (len === 0) break;
    if ((len & 0xc0) === 0xc0) {
      cursor = ((len & 0x3f) << 8) | buf[cursor + 1];
      continue;
    }
    labels.push(buf.subarray(cursor + 1, cursor + 1 + len).toString("utf8"));
    cursor += 1 + len;
  }
  return { name: labels.join(".") };
}

function uint16(value: number): Buffer {
  const buf = Buffer.alloc(2);
  buf.writeUInt16BE(value);
  return buf;
}

function isIpv4(ip: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(ip);
}
