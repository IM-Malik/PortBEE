import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseNetbios, parseNtlmComputer, parsePtr, shortHost } from "./hostname.server.ts";

describe("shortHost", () => {
  it("keeps the machine name and drops the domain", () => {
    assert.equal(shortHost("PC-1.corp.local."), "PC-1");
    assert.equal(shortHost("ubuntu.local"), "ubuntu");
    assert.equal(shortHost("10.1.2.3"), null);
    assert.equal(shortHost("*"), null);
  });
});

describe("parseNetbios", () => {
  it("reads the Windows computer name and ignores the workgroup", () => {
    const packet = Buffer.alloc(12 + 34 + 4 + 2 + 2 + 2 + 4 + 2 + 1 + 18 * 2);
    packet.writeUInt16BE(1, 6);
    packet[12] = 32;
    packet.write("CKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", 13, "ascii");
    let offset = 12 + 34 + 4;
    packet[offset] = 0xc0;
    packet[offset + 1] = 12;
    offset += 2;
    packet.writeUInt16BE(0x21, offset);
    offset += 8;
    packet.writeUInt16BE(1 + 36, offset);
    offset += 2;
    packet[offset] = 2;
    offset += 1;
    writeNbName(packet, offset, "WORKGROUP", 0x00, 0x8000);
    writeNbName(packet, offset + 18, "DESKTOP-1", 0x00, 0x0400);
    assert.equal(parseNetbios(packet), "DESKTOP-1");
  });
});

describe("parseNtlmComputer", () => {
  it("reads the computer name from an SMB challenge", () => {
    const name = Buffer.from("WIN-PC", "utf16le");
    const av = Buffer.alloc(4 + name.length + 4);
    av.writeUInt16LE(1, 0);
    av.writeUInt16LE(name.length, 2);
    name.copy(av, 4);
    const ntlm = Buffer.alloc(48 + av.length);
    ntlm.write("NTLMSSP\0", 0, "ascii");
    ntlm.writeUInt32LE(2, 8);
    ntlm.writeUInt16LE(av.length, 40);
    ntlm.writeUInt16LE(av.length, 42);
    ntlm.writeUInt32LE(48, 44);
    av.copy(ntlm, 48);
    const wrapped = Buffer.concat([Buffer.alloc(80), ntlm]);
    assert.equal(parseNtlmComputer(wrapped), "WIN-PC");
  });
});

describe("parsePtr", () => {
  it("reads an mDNS hostname", () => {
    const question = Buffer.concat([Buffer.from([1, 0x31, 0]), uint16(12), uint16(1)]);
    const rdata = Buffer.concat([
      Buffer.from([5]),
      Buffer.from("linux"),
      Buffer.from([5]),
      Buffer.from("local"),
      Buffer.from([0]),
    ]);
    const answer = Buffer.concat([
      Buffer.from([0xc0, 0x0c]),
      uint16(12),
      uint16(1),
      Buffer.alloc(4),
      uint16(rdata.length),
      rdata,
    ]);
    const header = Buffer.alloc(12);
    header.writeUInt16BE(1, 6);
    assert.equal(parsePtr(Buffer.concat([header, question, answer])), "linux.local");
  });
});

function uint16(value: number): Buffer {
  const buf = Buffer.alloc(2);
  buf.writeUInt16BE(value);
  return buf;
}

function writeNbName(buf: Buffer, offset: number, name: string, suffix: number, flags: number) {
  buf.write(name.padEnd(15, " ").slice(0, 15), offset, "ascii");
  buf[offset + 15] = suffix;
  buf.writeUInt16BE(flags, offset + 16);
}
